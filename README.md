# PulsePay — Event-Driven Payment & Webhook Orchestration Engine

PulsePay is a fault-tolerant, polyglot payment settlement, mobile money orchestration, and webhook delivery engine built with **TypeScript (Fastify)**, **Go**, **PostgreSQL**, **Apache Kafka (KRaft)**, **Redis**, **BullMQ**, and **Prometheus/Grafana**.

## Architecture

~~~text
Client ──POST /v1/payments(/mpesa/stk)──▶ [Ingestion API (TS/Fastify)]
       ──POST /v1/payouts/mpesa/b2c ───▶      │  ├─ Redis SET NX Distributed Lock (Lua Release)
                                              │  ├─ Safaricom Daraja STK Push & B2C Disbursements
                                              │  ├─ BullMQ STK Query Fallback (45s)
                                              │  └─ Single ACID TX:
                                              │       ├─ payment_intents / payouts
                                              │       ├─ ledger_entries (Double-Entry + Fee Split)
                                              │       └─ outbox_events
                                              ▼
                                     [Outbox Relay Worker] (FOR UPDATE SKIP LOCKED)
                                              │
                                              ▼
                                   [Apache Kafka (KRaft)]  (Partitioned by merchant_id)
                                              │
                                              ▼
                                [Webhook Dispatcher (Go)]  (HMAC-SHA256 Signed HTTP POST)
                                       │             │
                                  2xx OK          5xx / Timeout
                                       │             │
                                       ▼             ▼
                              webhook_deliveries  [BullMQ Retry Queue (Redis)]
                                                     │ (Exponential Backoff + Jitter)
                                                     ▼
                                               [webhooks.dlq] ──▶ POST /v1/admin/dlq/:id/replay
~~~

## Key Engineering Highlights
- **Safaricom M-Pesa Daraja STK Push & STK Query Reconciliation:** Two-phase Lipa Na M-Pesa Online initiation (`POST /v1/payments/mpesa/stk`) with Redis-cached OAuth tokens (`3300s` TTL), EAT (`UTC+3`) password generation, idempotent callback settlement (`POST /v1/providers/mpesa/callback`), and a delayed BullMQ reconciliation worker querying `/mpesa/stkpushquery/v1/query` if callbacks drop.
- **M-Pesa B2C Payouts, Overdraft Protection & Compensating Reversals:** Outbound disbursements (`POST /v1/payouts/mpesa/b2c`) with RSA PKCS#1 v1.5 `SecurityCredential` encryption, row-level `FOR UPDATE` locking on `MERCHANT_PAYABLE` to prevent race-condition overdrafts (`422 INSUFFICIENT_FUNDS`), atomic balance encumbrance, and compensating double-entry ledger reversals (`DEBIT CLEARING`, `CREDIT MERCHANT_PAYABLE`) on failed or timed-out Daraja callbacks.
- **Double-Entry Ledger, Fee Splits & Derived Statements:** Immutable `DEBIT`/`CREDIT` journal entries stored in integer minor units (`BIGINT`) with configurable basis-point platform fee splits (`PLATFORM_FEE_BPS` across `CLEARING`, `MERCHANT_PAYABLE`, and `PLATFORM_REVENUE`), derived merchant balances (`GET /v1/merchants/:id/balance`), paginated statements (`GET /v1/merchants/:id/ledger`), and global trial balance verification (`GET /v1/admin/ledger/summary`).
- **Idempotency & Concurrency:** Two-tier defense using Redis distributed locks (`SET NX` + atomic Lua release script) and PostgreSQL SHA-256 payload fingerprinting (`409` on concurrent duplicates, `422` on payload tampering).
- **Transactional Outbox & Partition-Ordered Streaming:** Zero dual-write risk between PostgreSQL and Kafka (`FOR UPDATE SKIP LOCKED`), keyed by `merchant_id` across 3 Kafka partitions with explicit consumer offset commits in Go.
- **Zero Head-of-Line Blocking Retries & Pre-Provisioned Observability:** Go handles low-latency hot-path delivery and offloads failures to BullMQ for jittered exponential backoff and Dead Letter Queue (`webhooks.dlq`) replay, with Prometheus metrics scraped into a pre-provisioned Grafana dashboard (`http://localhost:3001`).

## Concurrency & Throughput Benchmark (`npm run bench`)
Measured against the full containerized stack (PostgreSQL + Kafka KRaft + Redis + Fastify API):
- **Sustained Ingestion Throughput:** **241.1 req/s** (`500 / 500` `201 Created` responses across 25 concurrent workers in `2.07s`)
- **End-to-End ACID Latency:** **p50 `94.9ms`** | **p95 `174.7ms`** | **p99 `234.8ms`**
- **40-Way Double-Spend Race Test:** `1` fresh settlement (`201`), `37` concurrent lock rejections (`409`), `2` idempotent cache replays (`201`), exact `+50,000` minor balance delta, and `balanced: true` global double-entry trial balance.

## Quickstart (Full Containerized Stack)

~~~bash
cp .env.example .env
docker compose up -d --build
npm run bench
~~~

- **Ingestion API:** `http://localhost:3000` (`/health`, `/metrics`, `/v1/payments`, `/v1/payments/mpesa/stk`, `/v1/payouts/mpesa/b2c`, `/v1/merchants/:id/balance`, `/v1/merchants/:id/ledger`, `/v1/admin/ledger/summary`, `/v1/admin/deliveries`)
- **Prometheus:** `http://localhost:9090`
- **Grafana (Pre-Provisioned Dashboard):** `http://localhost:3001` (`admin` / `pulsepay_admin`)

## Architecture Decision Records
- [ADR 001: Transactional Outbox over Dual Writes](docs/adr/001-transactional-outbox-over-dual-writes.md)
- [ADR 002: Separating Kafka Hot-Path Dispatch from BullMQ Delayed Retries](docs/adr/002-kafka-hot-path-with-bullmq-delayed-retries.md)
