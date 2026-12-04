import crypto from 'node:crypto';
import { redis } from '../../db/redis.js';

export interface StkPushRequest {
  phoneNumber: string; // Format: 2547XXXXXXXX or 2541XXXXXXXX
  amountKes: number;   // Whole KES integer required by Daraja
  accountReference: string;
  transactionDesc: string;
}

export interface StkPushResponse {
  MerchantRequestID: string;
  CheckoutRequestID: string;
  ResponseCode: string;
  ResponseDescription: string;
  CustomerMessage: string;
}

export interface StkQueryResponse {
  ResponseCode: string;
  ResponseDescription: string;
  MerchantRequestID: string;
  CheckoutRequestID: string;
  ResultCode: string;
  ResultDesc: string;
}

export class DarajaClient {
  private readonly baseUrl: string;
  private readonly consumerKey: string;
  private readonly consumerSecret: string;
  private readonly shortCode: string;
  private readonly passkey: string;
  private readonly callbackUrl: string;
  private readonly mockMode: boolean;

  constructor() {
    const env = process.env.MPESA_ENV ?? 'sandbox';
    this.baseUrl =
      env === 'production'
        ? 'https://api.safaricom.co.ke'
        : 'https://sandbox.safaricom.co.ke';
    this.consumerKey = process.env.MPESA_CONSUMER_KEY ?? 'sandbox_key';
    this.consumerSecret = process.env.MPESA_CONSUMER_SECRET ?? 'sandbox_secret';
    this.shortCode = process.env.MPESA_SHORTCODE ?? '174379';
    this.passkey =
      process.env.MPESA_PASSKEY ??
      'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919';
    this.callbackUrl =
      process.env.MPESA_CALLBACK_URL ?? 'https://example.com/v1/providers/mpesa/callback';
    this.mockMode = process.env.MPESA_MOCK_MODE === 'true';
  }

  /**
   * Formats current time as YYYYMMDDHHMMSS in Africa/Nairobi (UTC+3)
   */
  public getNairobiTimestamp(date = new Date()): string {
    const nairobiMs = date.getTime() + 3 * 60 * 60 * 1000;
    const eat = new Date(nairobiMs);
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
      `${eat.getUTCFullYear()}` +
      `${pad(eat.getUTCMonth() + 1)}` +
      `${pad(eat.getUTCDate())}` +
      `${pad(eat.getUTCHours())}` +
      `${pad(eat.getUTCMinutes())}` +
      `${pad(eat.getUTCSeconds())}`
    );
  }

  public generatePassword(timestamp: string): string {
    return Buffer.from(`${this.shortCode}${this.passkey}${timestamp}`).toString('base64');
  }

  public async getAccessToken(): Promise<string> {
    if (this.mockMode) return 'mock_daraja_bearer_token';

    const cacheKey = `mpesa:oauth:token:${this.shortCode}`;
    const cached = await redis.get(cacheKey);
    if (cached) return cached;

    const basicAuth = Buffer.from(`${this.consumerKey}:${this.consumerSecret}`).toString('base64');
    const res = await fetch(
      `${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${basicAuth}` },
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Daraja OAuth failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as { access_token: string; expires_in?: string };
    await redis.set(cacheKey, data.access_token, 'EX', 3300);
    return data.access_token;
  }

  public async initiateStkPush(input: StkPushRequest): Promise<StkPushResponse> {
    if (this.mockMode) {
      const uid = crypto.randomUUID().slice(0, 12);
      return {
        MerchantRequestID: `mock-mr-${uid}`,
        CheckoutRequestID: `ws_CO_${Date.now()}_${uid}`,
        ResponseCode: '0',
        ResponseDescription: 'Success. Request accepted for processing',
        CustomerMessage: 'Success. Request accepted for processing',
      };
    }

    const token = await this.getAccessToken();
    const timestamp = this.getNairobiTimestamp();
    const password = this.generatePassword(timestamp);

    const payload = {
      BusinessShortCode: this.shortCode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(input.amountKes),
      PartyA: input.phoneNumber,
      PartyB: this.shortCode,
      PhoneNumber: input.phoneNumber,
      CallBackURL: this.callbackUrl,
      AccountReference: input.accountReference.slice(0, 12),
      TransactionDesc: input.transactionDesc.slice(0, 13),
    };

    const res = await fetch(`${this.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json()) as StkPushResponse & { errorMessage?: string };
    if (!res.ok || data.ResponseCode !== '0') {
      throw new Error(
        `Daraja STK Push rejected: ${data.errorMessage ?? data.ResponseDescription ?? res.status}`
      );
    }

    return data;
  }

  public async queryStkPushStatus(checkoutRequestId: string): Promise<StkQueryResponse> {
    if (this.mockMode) {
      const mockResultCode = process.env.MPESA_MOCK_QUERY_RESULT_CODE ?? '0';
      const descriptions: Record<string, string> = {
        '0': 'The service request is processed successfully.',
        '1032': 'Request cancelled by user',
        '1037': 'DS timeout user cannot be reached',
        '4999': 'Transaction is still under processing',
      };
      return {
        ResponseCode: '0',
        ResponseDescription: 'The service request has been accepted successfully',
        MerchantRequestID: `mock-mr-query`,
        CheckoutRequestID: checkoutRequestId,
        ResultCode: mockResultCode,
        ResultDesc: descriptions[mockResultCode] ?? 'Mock query status',
      };
    }

    const token = await this.getAccessToken();
    const timestamp = this.getNairobiTimestamp();
    const password = this.generatePassword(timestamp);

    const payload = {
      BusinessShortCode: this.shortCode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    };

    const res = await fetch(`${this.baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json()) as StkQueryResponse & { errorMessage?: string };
    if (!res.ok) {
      throw new Error(
        `Daraja STK Query failed (${res.status}): ${data.errorMessage ?? data.ResponseDescription ?? 'Unknown error'}`
      );
    }

    return data;
  }
}
