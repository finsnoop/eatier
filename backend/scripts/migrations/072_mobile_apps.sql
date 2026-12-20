-- Migration 072: native iOS / Android apps
-- * mobile_devices: push tokens registered by the apps (APNs for iOS, FCM for Android)
-- * notifications.push_sent_at + trigger: every notification row, however it is written,
--   is announced on the 'itiyum_notification' channel so the push worker can deliver it.
-- * notification_settings: the columns /api/notifications/settings reads and writes
--   (missing on databases created from the base schema, which made that route fail).

CREATE TABLE IF NOT EXISTS mobile_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform VARCHAR(10) NOT NULL CHECK (platform IN ('ios', 'android')),
  token VARCHAR(512) NOT NULL UNIQUE,
  app_version VARCHAR(40),
  -- APNs tokens from development builds only work against the sandbox gateway.
  environment VARCHAR(12) NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'sandbox')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mobile_devices_user ON mobile_devices(user_id);

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_sent_at TIMESTAMPTZ;
-- Existing notifications must never be pushed retroactively.
UPDATE notifications SET push_sent_at = COALESCE(created_at, NOW()) WHERE push_sent_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_push_pending
  ON notifications(created_at) WHERE push_sent_at IS NULL;

CREATE OR REPLACE FUNCTION itiyum_announce_notification() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('itiyum_notification', NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_announce_notification ON notifications;
CREATE TRIGGER trg_announce_notification
  AFTER INSERT ON notifications
  FOR EACH ROW EXECUTE FUNCTION itiyum_announce_notification();

ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS email_messages BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_updates BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_customer_alerts BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_marketing BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_system BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS push_messages BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS push_updates BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS push_customer_alerts BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS push_bookings BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS push_reviews BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS sms_enabled BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_bookings BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_urgent_only BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS quiet_hours_enabled BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS quiet_hours_start TIME DEFAULT '22:00',
  ADD COLUMN IF NOT EXISTS quiet_hours_end TIME DEFAULT '07:00',
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(64) DEFAULT 'Africa/Johannesburg';
