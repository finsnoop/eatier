#!/usr/bin/env node
/**
 * Refresh materialized views periodically
 * Run this via cron or node-cron to keep materialized views fresh
 */

const { Pool } = require('pg');
const path = require('path');

// Load environment
const isProduction = process.env.NODE_ENV === 'production';
const isDocker = process.env.DB_HOST === 'postgres';

if (!isProduction && !isDocker) {
  const envLocalPath = path.join(__dirname, '..', '.env.local');
  const envPath = path.join(__dirname, '..', '.env');
  
  if (require('fs').existsSync(envLocalPath)) {
    require('dotenv').config({ path: envLocalPath });
  } else if (require('fs').existsSync(envPath)) {
    require('dotenv').config({ path: envPath });
  }
}

const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'itiyum_db',
  password: process.env.DB_PASSWORD || 'password',
  port: parseInt(process.env.DB_PORT) || 5432,
});

async function refreshMaterializedViews() {
  const client = await pool.connect();
  
  try {
    console.log('🔄 Refreshing materialized views...');
    
    // Get all materialized views
    const views = await client.query(`
      SELECT matviewname 
      FROM pg_matviews 
      WHERE schemaname = 'public'
    `);
    
    if (views.rows.length === 0) {
      console.log('ℹ️  No materialized views found');
      return;
    }
    
    for (const view of views.rows) {
      const viewName = view.matviewname;
      try {
        console.log(`  📊 Refreshing ${viewName}...`);
        await client.query(`REFRESH MATERIALIZED VIEW ${viewName}`);
        console.log(`  ✅ ${viewName} refreshed`);
      } catch (error) {
        console.error(`  ❌ Failed to refresh ${viewName}:`, error.message);
      }
    }
    
    console.log('✅ All materialized views refreshed\n');
  } catch (error) {
    console.error('❌ Error refreshing materialized views:', error.message);
  } finally {
    client.release();
    await pool.end();
  }
}

// Run immediately
refreshMaterializedViews();
