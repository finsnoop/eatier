-- Migration 064: columns written by booking status changes but missing from the
-- schema, so confirming a booking or marking a no-show failed.
DO $$
BEGIN
  IF to_regclass('public.bookings') IS NOT NULL THEN
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS no_show_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE;
  END IF;
END $$;
