-- Migration 052: Production stability improvements
-- Adds migration tracking, connection validation, and health checks

-- 1. Create migrations tracking table (if not exists)
CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(20) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    checksum VARCHAR(64),
    success BOOLEAN DEFAULT true,
    error_message TEXT
);

-- 2. Create index for faster lookups
CREATE INDEX IF NOT EXISTS idx_schema_migrations_applied 
    ON schema_migrations (applied_at DESC);

-- 3. Create function to check if migration has been applied
CREATE OR REPLACE FUNCTION migration_applied(p_version VARCHAR)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM schema_migrations 
        WHERE version = p_version AND success = true
    );
END;
$$ LANGUAGE plpgsql;

-- 4. Create function to record migration
CREATE OR REPLACE FUNCTION record_migration(
    p_version VARCHAR,
    p_name VARCHAR,
    p_checksum VARCHAR DEFAULT NULL,
    p_success BOOLEAN DEFAULT true,
    p_error TEXT DEFAULT NULL
) RETURNS VOID AS $$
BEGIN
    INSERT INTO schema_migrations (version, name, checksum, success, error_message)
    VALUES (p_version, p_name, p_checksum, p_success, p_error)
    ON CONFLICT (version) DO UPDATE SET
        applied_at = CURRENT_TIMESTAMP,
        success = EXCLUDED.success,
        error_message = EXCLUDED.error_message;
END;
$$ LANGUAGE plpgsql;

-- 5. Create materialized view refresh function
CREATE OR REPLACE FUNCTION refresh_admin_statistics()
RETURNS VOID AS $$
BEGIN
    -- Only refresh if the view exists
    IF EXISTS (
        SELECT 1 FROM pg_matviews 
        WHERE matviewname = 'admin_statistics'
    ) THEN
        REFRESH MATERIALIZED VIEW admin_statistics;
    END IF;
END;
$$ LANGUAGE plpgsql;

-- 6. Create health check function
CREATE OR REPLACE FUNCTION system_health_check()
RETURNS TABLE (
    component VARCHAR,
    status VARCHAR,
    details TEXT
) AS $$
BEGIN
    -- Check database connection
    RETURN QUERY SELECT 'database'::VARCHAR, 'ok'::VARCHAR, 'connected'::TEXT;
    
    -- Check if critical tables exist
    RETURN QUERY SELECT 
        'critical_tables'::VARCHAR,
        CASE 
            WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'users')
            THEN 'ok'::VARCHAR
            ELSE 'error'::VARCHAR
        END,
        'users table exists'::TEXT;
    
    -- Check if migrations table exists
    RETURN QUERY SELECT 
        'migrations'::VARCHAR,
        CASE 
            WHEN EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'schema_migrations')
            THEN 'ok'::VARCHAR
            ELSE 'warning'::VARCHAR
        END,
        'migration tracking active'::TEXT;
    
    -- Check materialized view freshness (if exists)
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'admin_statistics') THEN
        RETURN QUERY SELECT 
            'materialized_views'::VARCHAR,
            'ok'::VARCHAR,
            'admin_statistics exists'::TEXT;
    END IF;
    
    RETURN;
END;
$$ LANGUAGE plpgsql;

-- 7. Create view for migration status
CREATE OR REPLACE VIEW migration_status AS
SELECT 
    version,
    name,
    applied_at,
    success,
    error_message,
    AGE(CURRENT_TIMESTAMP, applied_at) as age
FROM schema_migrations
ORDER BY applied_at DESC;

-- 8. Record this migration
SELECT record_migration('052', 'production_stability');

