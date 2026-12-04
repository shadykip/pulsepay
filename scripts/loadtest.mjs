import crypto from 'node:crypto';

const API_URL = process.env.API_URL ?? 'http://localhost:3000';
const MERCHANT_ID = '11111111-1111-4111-8111-111111111111';
const TOTAL_REQUESTS = Number(process.env.LOADTEST_REQUESTS ?? 500);
const CONCURRENCY = Number(process.env.LOADTEST_CONCURRENCY ?? 25);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

async function runThroughputBenchmark() {
  console.log(`\n=== Phase 1: High-Concurrency Payment Ingestion (${TOTAL_REQUESTS} reqs, ${CONCURRENCY} workers) ===`);
  const latencies = [];
  const statusCounts = {};
  let nextIdx = 0;

  const t0 = performance.now();

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= TOTAL_REQUESTS) break;
      const uid = `${Date.now()}-${i}-${crypto.randomBytes(3).toString('hex')}`;
      const reqStart = performance.now();
      const res = await fetch(`${API_URL}/v1/payments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `bench-idem-${uid}`,
        },
        body: JSON.stringify({
          merchant_id: MERCHANT_ID,
          external_reference: `BENCH-ORD-${uid}`,
          amount_minor: 1000,
          currency: 'KES',
        }),
      });
      const elapsedMs = performance.now() - reqStart;
      latencies.push(elapsedMs);
      statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1;
      await res.arrayBuffer();
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const totalSec = (performance.now() - t0) / 1000;
  latencies.sort((a, b) => a - b);

  console.log(`Completed ${TOTAL_REQUESTS} payments in ${totalSec.toFixed(2)}s (${(TOTAL_REQUESTS / totalSec).toFixed(1)} req/s)`);
  console.log('HTTP Status Distribution:', statusCounts);
  console.log(
    `Latency (ms) -> p50: ${percentile(latencies, 0.5).toFixed(1)}ms | p95: ${percentile(latencies, 0.95).toFixed(1)}ms | p99: ${percentile(latencies, 0.99).toFixed(1)}ms`
  );
}

async function runDoubleSpendRaceTest() {
  const raceSize = 40;
  const sharedKey = `race-idem-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const sharedRef = `RACE-ORD-${Date.now()}`;

  console.log(`\n=== Phase 2: Distributed Lock & Double-Spend Race (${raceSize} simultaneous identical requests) ===`);
  const beforeBal = await (await fetch(`${API_URL}/v1/merchants/${MERCHANT_ID}/balance`)).json();
  const startMinor = beforeBal.balances[0].balance_minor;

  const results = await Promise.all(
    Array.from({ length: raceSize }, () =>
      fetch(`${API_URL}/v1/payments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': sharedKey,
        },
        body: JSON.stringify({
          merchant_id: MERCHANT_ID,
          external_reference: sharedRef,
          amount_minor: 50000,
          currency: 'KES',
        }),
      }).then(async (r) => ({ status: r.status, replay: r.headers.get('x-idempotent-replay') }))
    )
  );

  const summary = {};
  for (const r of results) {
    const label = r.replay === 'true' ? `${r.status}_REPLAY` : `${r.status}_FRESH`;
    summary[label] = (summary[label] ?? 0) + 1;
  }

  const afterBal = await (await fetch(`${API_URL}/v1/merchants/${MERCHANT_ID}/balance`)).json();
  const endMinor = afterBal.balances[0].balance_minor;
  const trial = await (await fetch(`${API_URL}/v1/admin/ledger/summary`)).json();

  console.log('Race Outcome Breakdown:', summary);
  console.log(`Merchant Balance Delta: +${endMinor - startMinor} minor (expected exact +50000)`);
  console.log(`Global Double-Entry Trial Balance Balanced: ${trial.balanced}`);

  if (endMinor - startMinor !== 50000 || !trial.balanced) {
    throw new Error('Ledger invariant violated during concurrency race!');
  }
}

async function waitForApi(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_URL}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`API at ${API_URL} did not become ready within ${timeoutMs}ms`);
}

await waitForApi();
await runThroughputBenchmark();
await runDoubleSpendRaceTest();
