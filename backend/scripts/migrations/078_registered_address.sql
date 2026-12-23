-- Migration 078: Itiyum's registered address on invoices (Admin → Finance → Settings).
-- Only fills it in when it has not been set yet; an address typed in by admin is kept.
INSERT INTO finance_settings (key, value, description)
VALUES ('legal_address', 'Beacon Rock, 301, 21 Lighthouse Rd, Durban, uMhlanga, 4320, South Africa', 'Registered address on invoices')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
WHERE COALESCE(finance_settings.value, '') = '';
