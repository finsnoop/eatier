-- Migration 053: Create business_photos table
-- This table stores photos for businesses (profile photos, background images, gallery)

CREATE TABLE IF NOT EXISTS business_photos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    photo_url TEXT NOT NULL,
    caption TEXT,
    photo_type VARCHAR(50) DEFAULT 'general',
    is_primary BOOLEAN DEFAULT FALSE,
    display_order INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Index for efficient lookups
CREATE INDEX IF NOT EXISTS idx_business_photos_business_id ON business_photos(business_id);
CREATE INDEX IF NOT EXISTS idx_business_photos_tenant_id ON business_photos(tenant_id);
CREATE INDEX IF NOT EXISTS idx_business_photos_type ON business_photos(photo_type);
CREATE INDEX IF NOT EXISTS idx_business_photos_primary ON business_photos(business_id, is_primary) WHERE is_primary = TRUE;
CREATE INDEX IF NOT EXISTS idx_business_photos_display_order ON business_photos(business_id, display_order);

-- Trigger to update updated_at timestamp
CREATE OR REPLACE FUNCTION update_business_photos_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_business_photos_updated_at ON business_photos;
CREATE TRIGGER trigger_business_photos_updated_at
    BEFORE UPDATE ON business_photos
    FOR EACH ROW
    EXECUTE FUNCTION update_business_photos_updated_at();

COMMENT ON TABLE business_photos IS 'Stores photos for businesses (profile photos, background images, gallery)';
COMMENT ON COLUMN business_photos.photo_type IS 'Type of photo: profile, background, gallery, general';
COMMENT ON COLUMN business_photos.is_primary IS 'Whether this is the primary/featured photo for the business';
COMMENT ON COLUMN business_photos.display_order IS 'Order in which photos should be displayed';
