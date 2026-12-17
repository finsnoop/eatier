#!/usr/bin/env node
/**
 * Production-safe migration runner
 * - Tracks applied migrations in schema_migrations table
 * - Skips already-applied migrations
 * - Records success/failure with timestamps
 * - Validates database connection before running
 */

const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'itiyum_db',
  password: process.env.DB_PASSWORD || 'password',
  port: parseInt(process.env.DB_PORT) || 5432,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

// Ensure migrations tracking table exists
async function ensureMigrationsTable() {
  const client = await pool.connect();
  try {
    // Check if table already exists
    const tableExists = await client.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'schema_migrations'
      )
    `);
    
    if (!tableExists.rows[0].exists) {
      // Create table with schema matching migration 000
      await client.query(`
        CREATE TABLE schema_migrations (
          id SERIAL PRIMARY KEY,
          version VARCHAR(255) NOT NULL UNIQUE,
          name VARCHAR(255),
          applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          execution_time_ms INTEGER,
          checksum VARCHAR(64),
          success BOOLEAN DEFAULT true,
          error_message TEXT
        )
      `);
      
      await client.query(`
        CREATE INDEX idx_schema_migrations_version ON schema_migrations(version)
      `);
      
      console.log('✅ Created schema_migrations tracking table');
    } else {
      // Table exists - ensure it has the columns we need
      const hasSuccessCol = await client.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.columns 
          WHERE table_name = 'schema_migrations' AND column_name = 'success'
        )
      `);
      
      if (!hasSuccessCol.rows[0].exists) {
        await client.query(`
          ALTER TABLE schema_migrations 
          ADD COLUMN success BOOLEAN DEFAULT true,
          ADD COLUMN error_message TEXT
        `);
        console.log('✅ Added success/error columns to schema_migrations');
      }
    }
  } finally {
    client.release();
  }
}

// Check if migration has been applied
async function isMigrationApplied(version) {
  const client = await pool.connect();
  try {
    const result = await client.query(
      'SELECT success FROM schema_migrations WHERE version = $1',
      [version]
    );
    return result.rows.length > 0 && result.rows[0].success === true;
  } finally {
    client.release();
  }
}

// Record migration result
async function recordMigration(version, name, checksum, success, error = null) {
  const client = await pool.connect();
  try {
    await client.query(`
      INSERT INTO schema_migrations (version, name, checksum, success, error_message)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (version) DO UPDATE SET
        applied_at = CURRENT_TIMESTAMP,
        success = EXCLUDED.success,
        error_message = EXCLUDED.error_message
    `, [version, name, checksum, success, error]);
  } finally {
    client.release();
  }
}

// Calculate file checksum
function calculateChecksum(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  return crypto.createHash('sha256').update(content).digest('hex');
}

// Run a single migration
async function runMigration(filePath) {
  const filename = path.basename(filePath);
  const match = filename.match(/^(\d+)_/);
  if (!match) {
    console.log(`⚠️  Skipping ${filename} - invalid naming convention`);
    return;
  }
  
  const version = match[1];
  const name = filename.replace(/^\d+_/, '').replace('.sql', '');
  
  // Check if already applied
  if (await isMigrationApplied(version)) {
    console.log(`⏭️  Skipping ${filename} - already applied`);
    return;
  }
  
  console.log(`🔄 Applying ${filename}...`);
  
  const client = await pool.connect();
  const checksum = calculateChecksum(filePath);
  
  try {
    const sql = fs.readFileSync(filePath, 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    
    await recordMigration(version, name, checksum, true);
    console.log(`✅ Applied ${filename}`);
  } catch (error) {
    await client.query('ROLLBACK');
    await recordMigration(version, name, checksum, false, error.message);
    console.error(`❌ Failed to apply ${filename}:`, error.message);
    throw error;
  } finally {
    client.release();
  }
}

// Run all pending migrations
async function runAllMigrations() {
  const migrationsDir = path.join(__dirname, 'migrations');
  
  if (!fs.existsSync(migrationsDir)) {
    console.error('❌ Migrations directory not found:', migrationsDir);
    process.exit(1);
  }
  
  // Ensure tracking table exists
  await ensureMigrationsTable();
  
  // Get all migration files
  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();
  
  console.log(`\n📋 Found ${files.length} migration files\n`);
  
  let applied = 0;
  let skipped = 0;
  let failed = 0;
  
  for (const file of files) {
    const filePath = path.join(migrationsDir, file);
    try {
      const before = await isMigrationApplied(file.match(/^(\d+)_/)[1]);
      await runMigration(filePath);
      const after = await isMigrationApplied(file.match(/^(\d+)_/)[1]);
      
      if (!before && after) applied++;
      else skipped++;
    } catch (error) {
      failed++;
      console.error(`\n❌ Migration failed: ${file}`);
      console.error(`   Error: ${error.message}`);
      if (error.detail) {
        console.error(`   Detail: ${error.detail}`);
      }
      if (error.hint) {
        console.error(`   Hint: ${error.hint}`);
      }
      console.error(`\n❌ Migration failed, stopping\n`);
      break;
    }
  }
  
  console.log(`\n📊 Migration Summary:`);
  console.log(`   Applied: ${applied}`);
  console.log(`   Skipped: ${skipped}`);
  console.log(`   Failed:  ${failed}\n`);
  
  return { applied, skipped, failed };
}

// Health check
async function healthCheck() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    
    const migrationsTableExists = await client.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'schema_migrations'
      )
    `);
    
    let migrationStatus = null;
    if (migrationsTableExists.rows[0].exists) {
      const status = await client.query(`
        SELECT version, name, applied_at, success 
        FROM schema_migrations 
        ORDER BY applied_at DESC 
        LIMIT 10
      `);
      migrationStatus = status.rows;
    }
    
    return {
      status: 'healthy',
      database: 'connected',
      migrationsTable: migrationsTableExists.rows[0].exists ? 'exists' : 'missing',
      recentMigrations: migrationStatus,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      database: 'disconnected',
      error: error.message,
      timestamp: new Date().toISOString()
    };
  } finally {
    client.release();
  }
}

// CLI interface
async function main() {
  const command = process.argv[2];
  
  try {
    switch (command) {
      case 'status':
        const status = await healthCheck();
        console.log(JSON.stringify(status, null, 2));
        break;
        
      case 'run':
        await runAllMigrations();
        break;
        
      case 'health':
        const health = await healthCheck();
        console.log(JSON.stringify(health, null, 2));
        process.exit(health.status === 'healthy' ? 0 : 1);
        break;
        
      default:
        console.log('Usage: node db-migrate.js [status|run|health]');
        console.log('  status  - Show migration tracking status');
        console.log('  run     - Run all pending migrations');
        console.log('  health  - Check database health (exit code 0=healthy, 1=unhealthy)');
        process.exit(1);
    }
  } catch (error) {
    console.error('❌ Fatal error:', error.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
