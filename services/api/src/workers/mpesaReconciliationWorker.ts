import { Worker, Queue, Job } from 'bullmq';
import { pool } from '../db/postgres.js';
import { redis } from '../db/redis.js';
import { DarajaClient } from '../providers/mpesa/darajaClient.js';
import { MpesaService } from '../providers/mpesa/mpesaService.js';

export interface StkReconciliationJobData {
  payment_intent_id: string;
  checkout_request_id: string;
}

export const mpesaReconciliationQueue = new Queue<StkReconciliationJobData>(
  'mpesa-stk-reconciliation',
  {
    connection: redis,
  }
);

let worker: Worker<StkReconciliationJobData> | null = null;

export async function reconcileStkIntent(
  paymentIntentId: string,
  checkoutRequestId: string,
  daraja = new DarajaClient(),
  mpesaService = new MpesaService()
) {
  const checkRes = await pool.query(
    `SELECT id, status FROM payment_intents WHERE id = $1`,
    [paymentIntentId]
  );

  if (checkRes.rows.length === 0) {
    return { action: 'not_found' };
  }

  // Fast-path skip if callback already settled or failed this intent
  if (checkRes.rows[0].status !== 'PENDING') {
    return { action: 'already_finalized', status: checkRes.rows[0].status };
  }

  const queryRes = await daraja.queryStkPushStatus(checkoutRequestId);
  const code = String(queryRes.ResultCode);

  // 4999 means Safaricom is still awaiting PIN entry -> retry with backoff
  if (code === '4999') {
    throw new Error(`STK Push ${checkoutRequestId} still processing (ResultCode 4999)`);
  }

  if (code === '0') {
    const fallbackReceipt = `QUERY-${checkoutRequestId.slice(-8).toUpperCase()}`;
    return mpesaService.settleIntentById(paymentIntentId, fallbackReceipt, 'STK_QUERY_FALLBACK');
  }

  return mpesaService.failIntentById(
    paymentIntentId,
    `Daraja STK Query terminal ResultCode=${code}: ${queryRes.ResultDesc}`
  );
}

export async function startMpesaReconciliationWorker(): Promise<void> {
  const daraja = new DarajaClient();
  const mpesaService = new MpesaService();

  worker = new Worker<StkReconciliationJobData>(
    'mpesa-stk-reconciliation',
    async (job: Job<StkReconciliationJobData>) => {
      const { payment_intent_id, checkout_request_id } = job.data;
      const result = await reconcileStkIntent(
        payment_intent_id,
        checkout_request_id,
        daraja,
        mpesaService
      );
      console.log(
        `[BullMQ:MpesaReconcile] intent=${payment_intent_id} action=${result.action}`
      );
      return result;
    },
    {
      connection: redis,
      concurrency: 5,
    }
  );

  console.log(
    '[BullMQ] M-Pesa STK reconciliation worker listening on queue "mpesa-stk-reconciliation"'
  );
}

export async function stopMpesaReconciliationWorker(): Promise<void> {
  if (worker) await worker.close();
  await mpesaReconciliationQueue.close();
}
