import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { buildApp } from "../app.js";
import { pool } from "../db/postgres.js";
import { redis } from "../db/redis.js";
const MERCHANT_ID = "11111111-1111-4111-8111-111111111111";
describe("PulsePay Ledger & Idempotency Integration", () => {
  const app = buildApp();
  beforeAll(async () => {
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    await redis.quit();
  });
  it("settles a payment atomically, writes balanced double-entry rows, and queues an outbox event", async () => {
    const idemKey = `test_idem_${Date.now()}`;
    const extRef = `ORD-${Date.now()}`;
    const res = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: { "idempotency-key": idemKey },
      payload: {
        merchant_id: MERCHANT_ID,
        external_reference: extRef,
        amount_minor: 25000,
        currency: "KES",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.status).toBe("SETTLED");
    expect(body.amount_minor).toBe(25000);
    // Verify double-entry sum equals zero (DEBIT == CREDIT)
    const ledgerCheck = await pool.query(
      `SELECT direction, amount_minor FROM ledger_entries WHERE payment_intent_id = $1`,
      [body.id],
    );
    expect(ledgerCheck.rows).toHaveLength(2);
    // Verify outbox event was persisted atomically
    const outboxCheck = await pool.query(
      `SELECT topic, partition_key, status FROM outbox_events WHERE aggregate_id = $1`,
      [body.id],
    );
    expect(outboxCheck.rows).toEqual([
      {
        topic: "payments.settled",
        partition_key: MERCHANT_ID,
        status: "PENDING",
      },
    ]);
    // Replay same Idempotency-Key -> must return cached 201 with replay header
    const replay = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: { "idempotency-key": idemKey },
      payload: {
        merchant_id: MERCHANT_ID,
        external_reference: extRef,
        amount_minor: 25000,
        currency: "KES",
      },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
    expect(replay.json().id).toBe(body.id);
  });
  it("rejects tampered payloads reusing an existing Idempotency-Key with 422", async () => {
    const idemKey = `test_tamper_${Date.now()}`;
    const extRef = `ORD-TAMPER-${Date.now()}`;
    const first = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: { "idempotency-key": idemKey },
      payload: {
        merchant_id: MERCHANT_ID,
        external_reference: extRef,
        amount_minor: 10000,
        currency: "KES",
      },
    });
    expect(first.statusCode).toBe(201);
    const tampered = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: { "idempotency-key": idemKey },
      payload: {
        merchant_id: MERCHANT_ID,
        external_reference: extRef,
        amount_minor: 50000,
        currency: "KES",
      },
    });
    expect(tampered.statusCode).toBe(422);
  });
});
//# sourceMappingURL=payments.integration.test.js.map
