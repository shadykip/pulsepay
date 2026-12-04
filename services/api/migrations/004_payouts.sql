-- 1. Payouts (Outbound B2C Disbursements)
CREATE TABLE IF NOT EXISTS payouts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    external_reference TEXT NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL DEFAULT 'KES',
    provider VARCHAR(32) NOT NULL DEFAULT 'MPESA_B2C',
    command_id VARCHAR(32) NOT NULL DEFAULT 'BusinessPayment',
    recipient_msisdn VARCHAR(20) NOT NULL,
    originator_conversation_id VARCHAR(128) UNIQUE,
    conversation_id VARCHAR(128) UNIQUE,
    provider_receipt VARCHAR(64) UNIQUE,
    failure_reason TEXT,
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'SETTLED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_id, external_reference)
);

CREATE INDEX IF NOT EXISTS idx_payouts_merchant_id ON payouts(merchant_id);

-- 2. Allow ledger_entries to reference either a payment_intent OR a payout
ALTER TABLE ledger_entries
  ALTER COLUMN payment_intent_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS payout_id UUID REFERENCES payouts(id);

ALTER TABLE ledger_entries
  DROP CONSTRAINT IF EXISTS chk_ledger_entries_source_xor;

ALTER TABLE ledger_entries
  ADD CONSTRAINT chk_ledger_entries_source_xor
  CHECK ((payment_intent_id IS NOT NULL) <> (payout_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_ledger_entries_payout_id
  ON ledger_entries(payout_id)
  WHERE payout_id IS NOT NULL;
