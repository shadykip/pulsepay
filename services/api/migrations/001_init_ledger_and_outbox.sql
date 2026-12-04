-- Enable UUIDv7/v4 generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Merchants
CREATE TABLE merchants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    webhook_url TEXT NOT NULL,
    webhook_secret TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Double-Entry Ledger Accounts
CREATE TABLE ledger_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID REFERENCES merchants(id), -- NULL for platform-level clearing/fee accounts
    account_type TEXT NOT NULL CHECK (account_type IN ('CLEARING', 'MERCHANT_PAYABLE', 'PLATFORM_REVENUE')),
    currency CHAR(3) NOT NULL DEFAULT 'KES',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_id, account_type, currency)
);

-- 3. Payment Intents (Business-level state)
CREATE TABLE payment_intents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    external_reference TEXT NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    currency CHAR(3) NOT NULL DEFAULT 'KES',
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'SETTLED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_id, external_reference)
);

-- 4. Immutable Double-Entry Ledger Journal
CREATE TABLE ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_intent_id UUID NOT NULL REFERENCES payment_intents(id),
    account_id UUID NOT NULL REFERENCES ledger_accounts(id),
    direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ledger_entries_account_id ON ledger_entries(account_id);
CREATE INDEX idx_ledger_entries_payment_id ON ledger_entries(payment_intent_id);

-- 5. Idempotency Store
CREATE TABLE idempotency_keys (
    merchant_id UUID NOT NULL REFERENCES merchants(id),
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
    response_code INT,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
    PRIMARY KEY (merchant_id, idempotency_key)
);

-- 6. Transactional Outbox
CREATE TABLE outbox_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_type TEXT NOT NULL,      -- e.g., 'PAYMENT_INTENT'
    aggregate_id UUID NOT NULL,        -- e.g., payment_intent.id
    partition_key TEXT NOT NULL,       -- merchant_id (guarantees Kafka partition ordering)
    topic TEXT NOT NULL,               -- e.g., 'payments.settled'
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ
);

-- Partial index keeps outbox polling fast even when millions of historical rows exist
CREATE INDEX idx_outbox_pending ON outbox_events(created_at) WHERE status = 'PENDING';

-- Seed a global platform clearing account + 1 test merchant for immediate development
INSERT INTO ledger_accounts (id, merchant_id, account_type, currency)
VALUES ('00000000-0000-0000-0000-000000000001', NULL, 'CLEARING', 'KES');

INSERT INTO merchants (id, name, webhook_url, webhook_secret)
VALUES (
    '11111111-1111-1111-1111-111111111111',
    'Savannah Coffee Roasters',
    'http://localhost:4000/webhooks/pulsepay',
    'whsec_test_98a76f54e3210b'
);

INSERT INTO ledger_accounts (id, merchant_id, account_type, currency)
VALUES ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'MERCHANT_PAYABLE', 'KES');
