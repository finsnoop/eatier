const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');

const isProduction = process.env.NODE_ENV === 'production';

// Load environment variables:
// - Production (Server): Use .env file if it exists
// - Development (Local): Load from .env.local file
// - Docker: Uses container environment variables (DB_HOST='postgres')
const isDocker = process.env.DB_HOST === 'postgres';
const prodEnvPath = path.join(__dirname, '..', '.env');
const devEnvPath = path.join(__dirname, '..', '.env.local');

// Priority: .env (production) > .env.local (development)
if (!isDocker) {
  if (fs.existsSync(prodEnvPath)) {
    // Production .env file exists - use it
    require('dotenv').config({ path: prodEnvPath });
    console.log('🌐 Loaded .env for production');
  } else if (fs.existsSync(devEnvPath)) {
    // Fallback to .env.local for development
    require('dotenv').config({ path: devEnvPath });
    console.log('💻 Loaded .env.local for development');
  }
}

// Log environment for debugging (mask sensitive data)
console.log('🔧 Environment:', process.env.NODE_ENV || 'development');
console.log('🔧 DATABASE_URL exists:', !!process.env.DATABASE_URL);
if (process.env.DATABASE_URL) {
  // Log just the host part for debugging
  try {
    const url = new URL(process.env.DATABASE_URL);
    console.log('🔧 DATABASE_URL host:', url.host);
  } catch (e) {
    console.log('🔧 DATABASE_URL parse error:', e.message);
  }
}

// Configuration:
// - Production (Vercel): Use DATABASE_URL environment variable (Neon)
// - Development (Local): Use local PostgreSQL
let connectionConfig;
let pool;

try {
  if (process.env.DATABASE_URL) {
    // Clean the DATABASE_URL - remove any trailing newlines or whitespace
    const cleanDbUrl = process.env.DATABASE_URL.trim();
    console.log(isProduction ? '🌐 Using Neon production database' : '💻 Using local DATABASE_URL');
    connectionConfig = {
      connectionString: cleanDbUrl,
      // Verify the server certificate unless explicitly disabled (self-signed setups only).
      ssl: isProduction
        ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' }
        : false
    };
  } else {
    // Fallback: Use individual DB_* environment variables (local development only)
    console.log('💻 Using local development database (individual vars)');
    connectionConfig = {
      user: process.env.DB_USER || 'postgres',
      host: process.env.DB_HOST || 'localhost',
      database: process.env.DB_NAME || 'itiyum_db',
      password: process.env.DB_PASSWORD || 'password',
      port: parseInt(process.env.DB_PORT) || 5432,
      ssl: false
    };
  }

  // Bounded pool with timeouts: requests fail fast instead of hanging forever when the
  // pool is exhausted, and a runaway query cannot hold a connection indefinitely.
  Object.assign(connectionConfig, {
    max: parseInt(process.env.DB_POOL_MAX, 10) || 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: parseInt(process.env.DB_CONNECT_TIMEOUT_MS, 10) || 10000,
    statement_timeout: parseInt(process.env.DB_STATEMENT_TIMEOUT_MS, 10) || 30000,
    idle_in_transaction_session_timeout: 60000,
    application_name: 'itiyum-api'
  });

  pool = new Pool(connectionConfig);

  // An error on an idle client (DB restart, network blip) must not kill the API.
  // pg discards the broken client and the pool reconnects on the next query.
  pool.on('error', (err) => {
    console.error('❌ Database idle client error:', err.message);
  });

  // Safety net for transactions: if a route returns early after BEGIN without
  // COMMIT/ROLLBACK, roll back before the client goes back to the pool. Otherwise
  // the next request to get that client would run inside someone else's open
  // transaction and its writes would never be committed.
  const rawConnect = pool.connect.bind(pool);
  pool.connect = async (...args) => {
    if (args.length) return rawConnect(...args); // callback style: leave untouched
    const client = await rawConnect();
    // pg-pool assigns a fresh client.release on every checkout, so release is wrapped
    // each time; query is wrapped once per physical connection.
    if (!client.__txGuarded) {
      client.__txGuarded = true;
      client.__rawQuery = client.query.bind(client);
      client.query = (...q) => {
        const text = typeof q[0] === 'string' ? q[0] : q[0]?.text;
        if (typeof text === 'string') {
          const cmd = text.trim().slice(0, 16).toUpperCase();
          if (cmd.startsWith('BEGIN') || cmd.startsWith('START TRANSACTION')) client.__inTx = true;
          else if (cmd.startsWith('COMMIT') || cmd.startsWith('ROLLBACK') || cmd.startsWith('END')) client.__inTx = false;
        }
        return client.__rawQuery(...q);
      };
    }
    const rawQuery = client.__rawQuery;
    const rawRelease = client.release.bind(client);
    client.__inTx = false;
    client.release = (err) => {
      if (client.__inTx && !err) {
        client.__inTx = false;
        console.warn('⚠️  Connection released with an open transaction; rolling back');
        rawQuery('ROLLBACK').then(() => rawRelease(), (e) => rawRelease(e));
        return;
      }
      client.__inTx = false;
      return rawRelease(err);
    };
    return client;
  };

  // Health check function
  pool.healthCheck = async () => {
    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
      return { healthy: true, timestamp: new Date().toISOString() };
    } catch (error) {
      return { healthy: false, error: error.message, timestamp: new Date().toISOString() };
    } finally {
      client.release();
    }
  };

  // Validate connection before use
  pool.validateConnection = async () => {
    try {
      const health = await pool.healthCheck();
      if (!health.healthy) {
        console.warn('⚠️  Database connection unhealthy, attempting reconnection...');
        // Force pool to create new connections
        await pool.end();
        pool = new Pool(connectionConfig);
      }
      return health.healthy;
    } catch (error) {
      console.error('❌ Connection validation failed:', error.message);
      return false;
    }
  };
} catch (err) {
  console.error('❌ Failed to create database pool:', err.message);
  // Create a dummy pool that will throw on use
  pool = {
    query: async () => { throw new Error('Database not configured'); },
    connect: async () => { throw new Error('Database not configured'); },
    end: async () => {}
  };
}

module.exports = pool;
