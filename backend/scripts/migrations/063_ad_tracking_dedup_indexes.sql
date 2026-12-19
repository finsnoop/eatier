-- Migration 063: indexes for per-IP click/impression deduplication (ad fraud protection)
CREATE INDEX IF NOT EXISTS idx_ad_clicks_dedup ON ad_clicks (campaign_id, ip_address, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ad_impressions_dedup ON ad_impressions (campaign_id, ip_address, created_at DESC);
