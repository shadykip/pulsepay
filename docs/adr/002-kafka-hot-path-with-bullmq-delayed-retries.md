# ADR 002: Separating Kafka Hot-Path Dispatch from BullMQ Delayed Retries

## Status
Accepted

## Context
Merchant webhook endpoints frequently suffer transient outages or slow responses. Retrying failed HTTP deliveries inside the Go Kafka consumer would block the partition consumer loop, causing head-of-line blocking for healthy merchants sharing that partition.

## Decision
- **Hot Path (Go + Kafka):** The Go dispatcher executes a single outbound HTTP POST (3s timeout, HMAC-SHA256 signed). On failure, it immediately enqueues a retry job into Redis-backed **BullMQ** and commits the Kafka offset.
- **Retry Path (BullMQ):** Executes exponential backoff (`2s -> 4s -> 8s -> 16s`) with `25%` jitter to prevent thundering herds, routing permanently failed events to `webhooks.dlq`.

## Consequences
- Kafka consumer lag stays near zero even during widespread downstream merchant outages.
- Operators can inspect and replay DLQ events via `/v1/admin/dlq/:eventId/replay`.
