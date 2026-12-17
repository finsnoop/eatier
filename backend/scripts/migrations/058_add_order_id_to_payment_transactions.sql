-- Migration: Add order_id to payment_transactions
-- This allows payment transactions to be linked to orders

ALTER TABLE payment_transactions 
ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES orders(id) ON DELETE SET NULL;

-- Add index for faster lookups
CREATE INDEX IF NOT EXISTS idx_payment_transactions_order_id 
ON payment_transactions(order_id);

-- Add comment for documentation
COMMENT ON COLUMN payment_transactions.order_id IS 'Reference to the order this payment is for';
