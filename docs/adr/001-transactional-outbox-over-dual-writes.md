# ADR 001: Transactional Outbox Pattern over Dual Writes

## Status
Accepted

## Context
When settling a payment intent, PulsePay must both persist immutable double-entry ledger records in PostgreSQL and publish a `payments.settled` event to Apache Kafka. Performing a direct `kafka.producer.send()` immediately after `COMMIT` introduces a dual-write hazard: a process crash or network partition between the two operations causes silent event loss and unnotified merchants.

## Decision
We persist outbound events into a PostgreSQL `outbox_events` table within the **exact same ACID transaction** as `payment_intents` and `ledger_entries`. An asynchronous Outbox Relay polls pending rows using `SELECT ... FOR UPDATE SKIP LOCKED`, publishes batches to Kafka with `acks=-1`, and marks rows `PUBLISHED`.

## Consequences
- **Guarantee:** At-least-once event publication with zero lost payments across crashes.
- **Scalability:** `SKIP LOCKED` allows horizontal scaling of relay workers without duplicate Kafka publishes.
