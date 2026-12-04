ALTER TABLE payment_intents
  ADD COLUMN IF NOT EXISTS provider VARCHAR(32) NOT NULL DEFAULT 'DIRECT',
  ADD COLUMN IF NOT EXISTS provider_checkout_id VARCHAR(128) UNIQUE,
  ADD COLUMN IF NOT EXISTS provider_receipt VARCHAR(64) UNIQUE,
  ADD COLUMN IF NOT EXISTS customer_msisdn VARCHAR(20);

CREATE INDEX IF NOT EXISTS idx_payment_intents_checkout_id
  ON payment_intents (provider_checkout_id)
  WHERE provider_checkout_id IS NOT NULL;
