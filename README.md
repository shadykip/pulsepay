# PulsePay — Event-Driven Payment & Webhook Orchestration Engine

PulsePay is a fault-tolerant, polyglot payment settlement and webhook delivery engine built with **TypeScript (Fastify)**, **Go**, **PostgreSQL**, **Apache Kafka (KRaft)**, **Redis**, **BullMQ**, and **Prometheus/Grafana**.

## Architecture

~~~text
Client ──POST /v1/payments(/mpesa/stk)──▶ [Ingestion API (TS/Fastify)]
                                              │  ├─ Redis SET NX Distributed Lock
                                              │  ├─ Safaricom Daraja STK Push + Callback
                                              │  └─ Single ACID TX:
                                              │       ├─ payment_intents
                                              │       ├─ ledger_entries (Double-Entry)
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
- **Safaricom M-Pesa Daraja Adapter:** Two-phase Lipa Na M-Pesa Online (STK Push) initiation (`POST /v1/payments/mpesa/stk`) with Redis-cached OAuth tokens (`3300s` TTL), EAT (`UTC+3`) password generation, and idempotent asynchronous callback settlement (`POST /v1/providers/mpesa/callback`) recording `MpesaReceiptNumber`.
- **Idempotency & Concurrency:** Two-tier defense using Redis distributed locks (`SET NX` + atomic Lua release script) and PostgreSQL SHA-256 payload fingerprinting (`409` on concurrent duplicates, `422` on payload tampering).
- **Double-Entry Ledger:** Immutable `DEBIT`/`CREDIT` journal entries stored in integer minor units (`BIGINT`)—balances are derived rather than blindly mutated.
- **Transactional Outbox:** Zero dual-write risk between PostgreSQL and Kafka, scaled horizontally via `FOR UPDATE SKIP LOCKED`.
- **Partition-Ordered Streaming:** Events keyed by `merchant_id` across 3 Kafka partitions guarantee per-merchant chronological ordering with explicit consumer offset commits in Go.
- **Zero Head-of-Line Blocking Retries:** Go handles low-latency hot-path delivery and offloads failures to BullMQ for jittered exponential backoff (`2s -> 4s -> 8s -> 16s`) and Dead Letter Queue (`webhooks.dlq`) replay.
- **Observability:** Prometheus metrics (`/metrics`) scraped into Grafana (`http://localhost:3001`).

## Quickstart (Full Containerized Stack)

~~~bash
cp .env.example .env
docker compose up -d --build
~~~

- **Ingestion API:** `http://localhost:3000` (`/health`, `/metrics`, `/v1/payments`, `/v1/payments/mpesa/stk`, `/v1/admin/deliveries`)
- **Prometheus:** `http://localhost:9090`
- **Grafana:** `http://localhost:3001` (`admin` / `pulsepay_admin`)

## Architecture Decision Records
- [ADR 001: Transactional Outbox over Dual Writes](docs/adr/001-transactional-outbox-over-dual-writes.md)
- [ADR 002: Separating Kafka Hot-Path Dispatch from BullMQ Delayed Retries](docs/adr/002-kafka-hot-path-with-bullmq-delayed-retries.md)
