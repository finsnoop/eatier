-- Migration 079: the registered address exactly as Itiyum uses it everywhere.
-- Replaces the empty value or the earlier wording from 078; an address typed in by admin is kept.
UPDATE finance_settings
SET value = 'Beacon Rock, 301, 21 Lighthouse Rd, Durban, uMhlanga, 4320', updated_at = NOW()
WHERE key = 'legal_address'
  AND COALESCE(value, '') IN ('', 'Beacon Rock, 301, 21 Lighthouse Rd, Durban, uMhlanga, 4320, South Africa');
