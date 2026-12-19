#!/usr/bin/env node

/**
 * ===================================
 * ITIYUM DATABASE SETUP SCRIPT
 * ===================================
 * This script handles complete database setup including:
 * - Database connection verification
 * - Schema creation
 * - Running all migrations in order
 * - Seeding initial data
 * - Verification of all tables
 *
 * Usage: node scripts/setup-database.js [options]
 * Options:
 *   --fresh     Drop all tables and start fresh
 *   --migrate   Run only pending migrations
 *   --verify    Only verify database status
 *   --help      Show this help message
 * ===================================
 */

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
require('dotenv').config();

// Colors for console output
const colors = {
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  bold: '\x1b[1m',
  reset: '\x1b[0m'
};

const log = {
  info: (msg) => console.log(`${colors.cyan}ℹ${colors.reset} ${msg}`),
  success: (msg) => console.log(`${colors.green}✓${colors.reset} ${msg}`),
  warning: (msg) => console.log(`${colors.yellow}⚠${colors.reset} ${msg}`),
  error: (msg) => console.log(`${colors.red}✗${colors.reset} ${msg}`),
  step: (num, msg) => console.log(`\n${colors.yellow}⏳ Step ${num}: ${msg}${colors.reset}`),
  header: (msg) => console.log(`\n${colors.blue}${colors.bold}${msg}${colors.reset}`),
  table: (name, count) => console.log(`   ${colors.green}✓${colors.reset} ${name} (${count} rows)`),
  tableMissing: (name) => console.log(`   ${colors.red}✗${colors.reset} ${name} ${colors.red}(missing)${colors.reset}`)
};

// Parse command line arguments
const args = process.argv.slice(2);
const options = {
  fresh: args.includes('--fresh'),
  migrate: args.includes('--migrate'),
  verify: args.includes('--verify'),
  help: args.includes('--help'),
  reset: args.find(a => a.startsWith('--reset='))?.split('=')[1]
};

if (options.help) {
  console.log(`
${colors.bold}ITIYUM DATABASE SETUP SCRIPT${colors.reset}

Usage: node scripts/setup-database.js [options]

Options:
  --fresh              Drop all tables and start fresh (DESTRUCTIVE!)
  --migrate            Run only pending migrations
  --verify             Only verify database status
  --reset=<migration>  Reset a specific migration to re-run it
  --help               Show this help message

Examples:
  node scripts/setup-database.js                            # Full setup
  node scripts/setup-database.js --migrate                  # Run pending migrations only
  node scripts/setup-database.js --verify                   # Check database status
  node scripts/setup-database.js --reset=003_create_indexes.sql  # Reset and re-run migration 003
`);
  process.exit(0);
}

// Database configuration
const dbConfig = {
  user: process.env.DB_USER || 'itiyum_user',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'itiyum_platform',
  password: process.env.DB_PASSWORD || 'itiyum_secure_password_2024',
  port: parseInt(process.env.DB_PORT) || 5432
};

const pool = new Pool(dbConfig);
const SCRIPT_DIR = __dirname;
const MIGRATIONS_DIR = path.join(SCRIPT_DIR, 'migrations');

// Core tables to verify
const CORE_TABLES = [
  'tenants', 'users', 'roles', 'permissions', 'user_roles',
  'businesses', 'bookings', 'reviews', 'menus', 'menu_items',
  'specialist_profiles', 'community_posts', 'notifications',
  'subscription_plans', 'user_subscriptions', 'payment_transactions'
];

async function tableExists(client, tableName) {
  const result = await client.query(
    "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = $1)",
    [tableName]
  );
  return result.rows[0].exists;
}

async function countRows(client, tableName) {
  try {
    const result = await client.query(`SELECT COUNT(*) FROM ${tableName}`);
    return parseInt(result.rows[0].count);
  } catch {
    return 0;
  }
}

async function getMigrationFiles() {
  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort();
  return files;
}

async function isMigrationRun(client, migrationName) {
  try {
    const result = await client.query(
      'SELECT COUNT(*) FROM schema_migrations WHERE migration_name = $1',
      [migrationName]
    );
    return parseInt(result.rows[0].count) > 0;
  } catch {
    return false;
  }
}

async function recordMigration(client, migrationName) {
  await client.query(
    'INSERT INTO schema_migrations (migration_name) VALUES ($1) ON CONFLICT DO NOTHING',
    [migrationName]
  );
}

async function runMigration(client, migrationFile) {
  const filePath = path.join(MIGRATIONS_DIR, migrationFile);
  const sql = fs.readFileSync(filePath, 'utf8');
  await client.query(sql);
}


async function verifyDatabase(client) {
  log.header('📋 Database Verification');

  let allOk = true;
  for (const table of CORE_TABLES) {
    if (await tableExists(client, table)) {
      const count = await countRows(client, table);
      log.table(table, count);
    } else {
      log.tableMissing(table);
      allOk = false;
    }
  }

  // Check subscription plans
  console.log(`\n${colors.cyan}💳 Subscription Plans:${colors.reset}`);
  if (await tableExists(client, 'subscription_plans')) {
    const plans = await client.query(
      'SELECT plan_code, name, user_type, monthly_price FROM subscription_plans ORDER BY display_order LIMIT 5'
    );
    if (plans.rows.length > 0) {
      plans.rows.forEach(p => {
        console.log(`   ${colors.green}✓${colors.reset} ${p.name} - R${p.monthly_price}/month`);
      });
    } else {
      log.warning('No subscription plans found. Run: node scripts/run-single-migration.js 015_seed_subscription_plans.sql');
    }
  }

  return allOk;
}

async function main() {
  console.log(`
${colors.blue}╔══════════════════════════════════════════════════════════════╗${colors.reset}
${colors.blue}║${colors.reset}           ${colors.bold}🍽️  ITIYUM DATABASE SETUP SCRIPT${colors.reset}                   ${colors.blue}║${colors.reset}
${colors.blue}╚══════════════════════════════════════════════════════════════╝${colors.reset}
`);

  console.log(`${colors.cyan}📊 Database Configuration:${colors.reset}`);
  console.log(`   Host:     ${colors.bold}${dbConfig.host}:${dbConfig.port}${colors.reset}`);
  console.log(`   Database: ${colors.bold}${dbConfig.database}${colors.reset}`);
  console.log(`   User:     ${colors.bold}${dbConfig.user}${colors.reset}`);

  const client = await pool.connect();
  let released = false;

  try {
    // Step 1: Test connection
    log.step(1, 'Testing database connection...');
    const versionResult = await client.query('SELECT version()');
    log.success(`Connected to PostgreSQL`);
    console.log(`   ${colors.cyan}${versionResult.rows[0].version.split(',')[0]}${colors.reset}`);

    // Verify only mode
    if (options.verify) {
      await verifyDatabase(client);
      return;
    }

    // Reset specific migration (if requested)
    if (options.reset) {
      log.step(2, `Resetting migration: ${options.reset}`);
      await client.query(
        'DELETE FROM schema_migrations WHERE migration_name = $1',
        [options.reset]
      );
      log.success(`Migration ${options.reset} has been reset and will be re-run`);
    }

    // Step 2: Fresh install (if requested) - the base schema DROPs and recreates all tables
    if (options.fresh) {
      log.step(2, 'Running fresh install...');
      console.log(`${colors.red}⚠️  WARNING: This will DELETE ALL DATA!${colors.reset}`);
      if (process.env.NODE_ENV === 'production' && process.env.ALLOW_FRESH_INSTALL !== 'true') {
        throw new Error('Refusing --fresh in production (set ALLOW_FRESH_INSTALL=true to override)');
      }
      await client.query(fs.readFileSync(path.join(SCRIPT_DIR, 'schema-with-rbac-multitenancy.sql'), 'utf8'));
      await client.query(fs.readFileSync(path.join(SCRIPT_DIR, 'seed-rbac.sql'), 'utf8'));
      log.success('Schema recreated');
    }

    // Steps 3-5: base schema (if empty), versioned migrations, initial admin.
    // Delegated to the same bootstrap the container uses, so there is one migration
    // runner and one schema_migrations format (the two used to conflict).
    log.step(3, 'Bootstrapping schema, migrations and admin...');
    client.release();
    released = true;
    await require('./bootstrap-database').bootstrap();
    return;
  } catch (error) {
    log.error(`Setup failed: ${error.message}`);
    console.error(error);
    process.exit(1);
  } finally {
    if (!released) client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});

