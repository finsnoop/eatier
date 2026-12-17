-- ============================================
-- Migration 000: Create schema_migrations tracking table
-- This table tracks which migrations have been applied to the database
-- ============================================

-- Create the schema_migrations table if it doesn't exist
CREATE TABLE IF NOT EXISTS schema_migrations (
    id SERIAL PRIMARY KEY,
    version VARCHAR(255) NOT NULL UNIQUE,
    name VARCHAR(255),
    applied_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    execution_time_ms INTEGER,
    checksum VARCHAR(64),
    success BOOLEAN DEFAULT true,
    error_message TEXT
);

-- Create index for faster lookups
CREATE INDEX IF NOT EXISTS idx_schema_migrations_version ON schema_migrations(version);

-- Ensure success and error_message columns exist (for tables created by older scripts)
DO $$
BEGIN
    -- Add success column if missing
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'schema_migrations' AND column_name = 'success'
    ) THEN
        ALTER TABLE schema_migrations ADD COLUMN success BOOLEAN DEFAULT true;
    END IF;
    
    -- Add error_message column if missing
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'schema_migrations' AND column_name = 'error_message'
    ) THEN
        ALTER TABLE schema_migrations ADD COLUMN error_message TEXT;
    END IF;
    
    RAISE NOTICE 'Migration 000_create_migrations_table.sql completed successfully';
END $$;

