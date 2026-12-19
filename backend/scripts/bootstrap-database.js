#!/usr/bin/env node
/**
 * Database bootstrap: builds a brand-new database and brings an existing one up to date.
 * Used by docker-entrypoint.sh and scripts/setup-database.js.
 *
 *   1. Empty database  -> base schema (schema-with-rbac-multitenancy.sql) + RBAC seed
 *   2. Always          -> versioned migrations via scripts/db-migrate.js
 *   3. Initial admin   -> created only if no active platform admin can sign in
 *
 * SECURITY: an existing admin password is NEVER reset, with one exception: if it is
 * still the default that used to be hardcoded in this repository (and was reset on every
 * container start), it is replaced, because that password is public.
 * The initial password comes from ADMIN_INITIAL_PASSWORD (min 12 chars); if unset, a
 * random one is generated and printed once. Change it after first sign-in.
 *
 * Env: DB_* or DATABASE_URL, ADMIN_EMAIL (default admin@itiyum.com), ADMIN_INITIAL_PASSWORD
 * Flags: --skip-migrations
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const SCRIPTS = __dirname;
// The value previously hardcoded (and redacted) in docker-entrypoint.sh / setup scripts.
const KNOWN_DEFAULT_PASSWORDS = ['REDACTED', 'admin123', 'password123', 'Admin@123'];
const PLACEHOLDER_HASH = '$2a$10$placeholder';

function makePool() {
  if (process.env.DATABASE_URL) {
    return new Pool({
      connectionString: process.env.DATABASE_URL.trim(),
      ssl: process.env.NODE_ENV === 'production'
        ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' }
        : false
    });
  }
  return new Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'itiyum_db',
    password: process.env.DB_PASSWORD,
    port: parseInt(process.env.DB_PORT, 10) || 5432
  });
}

async function tableExists(client, name) {
  const r = await client.query('SELECT to_regclass($1) AS t', [`public.${name}`]);
  return !!r.rows[0].t;
}

async function buildBaseSchema(client) {
  console.log('🚀 Empty database: creating base schema...');
  await client.query('BEGIN');
  try {
    await client.query(fs.readFileSync(path.join(SCRIPTS, 'schema-with-rbac-multitenancy.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(SCRIPTS, 'seed-rbac.sql'), 'utf8'));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
  console.log('✅ Base schema and roles created');
}

function runMigrations() {
  console.log('🔄 Running migrations...');
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'db-migrate.js'), 'run'], {
    encoding: 'utf8',
    env: process.env,
    timeout: 10 * 60 * 1000
  });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  // Show the summary and, on failure, exactly which migration failed and why
  console.log(out.split('\n')
    .filter(l => /Summary|Applied:|Skipped:|Failed:|❌|Error:|Detail:|Hint:/.test(l))
    .join('\n'));
  const failed = /Failed:\s*([1-9]\d*)/.exec(out);
  if (failed) throw new Error(`${failed[1]} migration(s) failed`);
  if (r.status !== 0) throw new Error('migration runner exited with an error');
}

function initialPassword() {
  const fromEnv = process.env.ADMIN_INITIAL_PASSWORD;
  if (fromEnv) {
    if (fromEnv.length < 12 || KNOWN_DEFAULT_PASSWORDS.includes(fromEnv)) {
      throw new Error('ADMIN_INITIAL_PASSWORD must be at least 12 characters and not a known default');
    }
    return { password: fromEnv, generated: false };
  }
  return { password: crypto.randomBytes(18).toString('base64url'), generated: true };
}

async function isKnownDefault(hash) {
  if (!hash || hash === PLACEHOLDER_HASH) return true;
  for (const candidate of KNOWN_DEFAULT_PASSWORDS) {
    try { if (await bcrypt.compare(candidate, hash)) return true; } catch (_) { return true; }
  }
  return false;
}

async function ensureInitialAdmin(client) {
  const email = (process.env.ADMIN_EMAIL || 'admin@itiyum.com').trim().toLowerCase();
  const tenant = await client.query("SELECT id FROM tenants WHERE slug = 'itiyum' LIMIT 1");
  if (!tenant.rows.length) {
    console.warn('⚠️  Platform tenant not found; skipping admin bootstrap');
    return;
  }
  const tenantId = tenant.rows[0].id;
  // Match the admin role regardless of stored case/format ("Itiyum Admin", "itiyum_admin"...)
  const role = await client.query(
    "SELECT id, name FROM roles WHERE lower(regexp_replace(trim(name), '[[:space:]_-]+', '_', 'g')) = 'itiyum_admin' ORDER BY name LIMIT 1");
  if (!role.rows.length) {
    // Without this role nobody can reach the admin dashboard; create it.
    const created = await client.query(
      "INSERT INTO roles (name, description) VALUES ('Itiyum Admin', 'Platform administrator') RETURNING id, name");
    role.rows.push(created.rows[0]);
    console.log('🔐 Created missing "Itiyum Admin" role');
  }

  const admins = await client.query(`
    SELECT u.id, u.email, u.password_hash FROM users u
    JOIN user_roles ur ON ur.user_id = u.id
    WHERE ur.role_id = $1 AND u.account_status = 'active'`, [role.rows[0].id]);

  // Replace any admin password that is publicly known (old hardcoded default/placeholder)
  let usable = 0;
  for (const admin of admins.rows) {
    if (await isKnownDefault(admin.password_hash)) {
      const { password, generated } = initialPassword();
      await client.query(
        `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
        [await bcrypt.hash(password, 12), admin.id]);
      await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tokens_valid_after TIMESTAMP WITH TIME ZONE');
      await client.query('UPDATE users SET tokens_valid_after = NOW() WHERE id = $1', [admin.id]);
      console.log(`🔐 Admin ${admin.email} had a publicly known default password; it has been replaced and all sessions revoked.`);
      if (generated) console.log(`   One-time password: ${password}  (sign in and change it now)`);
      usable++;
    } else {
      usable++;
    }
  }
  if (usable > 0) {
    console.log(`✅ ${usable} platform admin account(s) present`);
    return;
  }

  const { password, generated } = initialPassword();
  const hash = await bcrypt.hash(password, 12);
  const existing = await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [email]);
  let userId;
  if (existing.rows.length) {
    userId = existing.rows[0].id;
    await client.query(`UPDATE users SET password_hash = $1, account_status = 'active', updated_at = NOW() WHERE id = $2`, [hash, userId]);
  } else {
    const ins = await client.query(`
      INSERT INTO users (email, password_hash, first_name, last_name, account_status, email_verified, tenant_id)
      VALUES ($1, $2, 'Platform', 'Admin', 'active', true, $3) RETURNING id`, [email, hash, tenantId]);
    userId = ins.rows[0].id;
  }
  await client.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, role.rows[0].id]);
  console.log(`✅ Initial platform admin created: ${email}`);
  if (generated) console.log(`   One-time password: ${password}  (sign in and change it now, or set ADMIN_INITIAL_PASSWORD)`);
}

async function bootstrap({ skipMigrations = false } = {}) {
  const pool = makePool();
  const client = await pool.connect();
  try {
    if (!(await tableExists(client, 'users'))) {
      await buildBaseSchema(client);
    } else {
      console.log('✅ Base schema present');
    }
    if (!skipMigrations) {
      try {
        runMigrations();
      } catch (err) {
        // Never crash-loop the API over a migration: the deploy recreates containers
        // before health checks, so a fatal error here would take the site down.
        // BOOTSTRAP_STRICT=true restores fail-fast behaviour (e.g. for CI).
        if (process.env.BOOTSTRAP_STRICT === 'true') throw err;
        console.error(`❌ MIGRATIONS INCOMPLETE: ${err.message}. Starting anyway; run \`npm run migrate\` and check the output.`);
      }
    }
    await ensureInitialAdmin(client);
    try {
      await client.query('REFRESH MATERIALIZED VIEW admin_statistics');
    } catch (_) { /* view is optional */ }
    console.log('✅ Database ready');
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  bootstrap({ skipMigrations: process.argv.includes('--skip-migrations') })
    .catch((err) => {
      console.error('❌ Database bootstrap failed:', err.message);
      process.exit(1);
    });
}

module.exports = { bootstrap };
