-- Migration 067: persist the personal digital-card customisation (previously the
-- "Save" button only pretended to save).
ALTER TABLE users ADD COLUMN IF NOT EXISTS digital_card_customization JSONB;
