#!/usr/bin/env node
/**
 * Monitor database connection health and log warnings
 * Run this periodically or integrate into server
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

async function checkConnectionHealth() {
  const client = await pool.connect();
  
  try {
    const start = Date.now();
    await client.query('SELECT 1');
    const duration = Date.now() - start;
    
    // Check for slow connections
    if (duration > 1000) {
      console.warn(`⚠️  Slow database connection: ${duration}ms`);
    }
    
    // Check active connections
    const activeConnections = await client.query(`
      SELECT count(*) as count 
      FROM pg_stat_activity 
      WHERE state = 'active'
    `);
    
    const count = parseInt(activeConnections.rows[0].count);
    if (count > 50) {
      console.warn(`⚠️  High number of active connections: ${count}`);
    }
    
    console.log(`✅ Database healthy: ${duration}ms, ${count} active connections`);
    
    return {
      healthy: true,
      duration,
      activeConnections: count
    };
  } catch (error) {
    console.error('❌ Database connection unhealthy:', error.message);
    return {
      healthy: false,
      error: error.message
    };
  } finally {
    client.release();
    await pool.end();
  }
}

// Run immediately
checkConnectionHealth();
