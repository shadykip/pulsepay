export interface BalanceItem {
  account_type: string;
  currency: string;
  balance_minor: number;
}

export interface LedgerEntry {
  entry_id: string;
  entry_type: string;
  external_reference: string | null;
  provider: string | null;
  provider_receipt: string | null;
  account_type: string;
  currency: string;
  direction: 'DEBIT' | 'CREDIT';
  amount_minor: number;
  created_at: string;
}

export interface TrialSummary {
  balanced: boolean;
  global_debits_minor: number;
  global_credits_minor: number;
  breakdown: Array<{
    account_type: string;
    currency: string;
    total_debits_minor: number;
    total_credits_minor: number;
    net_credit_minus_debit_minor: number;
  }>;
}

export interface DeliveryRow {
  id: string;
  event_id: string;
  status: string;
  attempt_count: number;
  response_status: number | null;
  last_error: string | null;
  created_at: string;
}

export function formatKes(minor: number): string {
  return `KES ${(minor / 100).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
