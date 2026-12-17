-- Migration 056: Update payment method from mobile_money to ewallet
-- This migration updates all existing orders and payment methods from 'mobile_money' to 'ewallet'
-- to reflect the South African banking system's use of eWallet instead of mobile money

-- Update existing orders with mobile_money payment method to ewallet
UPDATE orders 
SET payment_method = 'ewallet' 
WHERE payment_method = 'mobile_money';

-- Update payment_methods table: drop old constraint, update records, add new constraint
DO $$
BEGIN
    -- Drop the old CHECK constraint
    ALTER TABLE payment_methods DROP CONSTRAINT IF EXISTS payment_methods_type_check;
    
    -- Update existing mobile_money records to ewallet
    UPDATE payment_methods 
    SET type = 'ewallet'
    WHERE type = 'mobile_money';
    
    -- Add new CHECK constraint with ewallet instead of mobile_money
    ALTER TABLE payment_methods 
    ADD CONSTRAINT payment_methods_type_check 
    CHECK (type::text = ANY (ARRAY['credit_card'::character varying, 'debit_card'::character varying, 'paypal'::character varying, 'bank_transfer'::character varying, 'ewallet'::character varying]::text[]));
END $$;

-- Update any configuration or settings that reference mobile_money
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'business_settings') THEN
        UPDATE business_settings 
        SET setting_value = 'ewallet'
        WHERE setting_key = 'payment_method' AND setting_value = 'mobile_money';
    END IF;
END $$;

-- Log the migration
DO $$
BEGIN
    RAISE NOTICE 'Migration 056: Updated payment method from mobile_money to ewallet';
END $$;
