/**
 * Work done without a connection, waiting to be sent (POST /sync/push). Each operation is created once,
 * never edited, sent in order, and identified by a UUID so resending can never record it twice.
 */
import type { SalePaymentInput, SaleLineInput, SyncPushOperation, SyncPushResult } from '../types';

export interface OutboxOp extends SyncPushOperation {
  /** who did it: only their own session may send it, so the server records the right person */
  user_id: string;
  user_name: string;
  /** shown on the offline receipt, e.g. "P3-0007" */
  local_number: string;
  /** for the phone's own lists */
  total: string;
  currency: string;
  /** for the lists: who it is for (a sale to a customer, a quote) */
  customer_name?: string | null;
  /** what this device needs to show or print it again (names, VAT); never sent to the server */
  meta?: Record<string, unknown> | null;
  /** a draft the server may hold from an online attempt that lost its connection: cancelled once this is in */
  draft_sale_id?: number | null;
  status: 'pending' | 'rejected' | 'done';
  attempts: number;
  error?: { code: string; message: string } | null;
  /** from the server once applied, e.g. { sale_id, sale_number } */
  result?: Record<string, unknown> | null;
  done_at?: string;
}

export interface SalePayload {
  location_id: number;
  register_id: number | null;
  customer_id: null;
  notes: string;
  items: SaleLineInput[];
  payments: SalePaymentInput[];
}

/** Operations this user can send now, oldest first, at most `max`. */
export function nextBatch(ops: OutboxOp[], userId: string, max: number): OutboxOp[] {
  return ops.filter((o) => o.status === 'pending' && o.user_id === userId).slice(0, max);
}

export const pending = (ops: OutboxOp[]) => ops.filter((o) => o.status === 'pending');
export const rejected = (ops: OutboxOp[]) => ops.filter((o) => o.status === 'rejected');

/**
 * Applies the server's answers: applied/duplicate → done (with the result), rejected → kept for the
 * record with its reason (a manager resolves it on the desktop), error/in_progress → stays pending.
 * Finished operations are kept for a day so their receipts can still be found, then dropped.
 */
export function applyResults(ops: OutboxOp[], results: SyncPushResult[], now = new Date()): OutboxOp[] {
  const byId = new Map(results.map((r) => [r.client_op_id, r]));
  const dayAgo = now.getTime() - 24 * 3600_000;
  return ops
    .map((o) => {
      const r = byId.get(o.client_op_id);
      if (!r) return o;
      if (r.status === 'applied' || r.status === 'duplicate') return { ...o, status: 'done' as const, result: r.result, error: null, done_at: now.toISOString(), attempts: o.attempts + 1 };
      if (r.status === 'rejected') return { ...o, status: 'rejected' as const, error: r.error, done_at: now.toISOString(), attempts: o.attempts + 1 };
      return { ...o, attempts: o.attempts + 1, error: r.error };
    })
    .filter((o) => o.status !== 'done' || !o.done_at || new Date(o.done_at).getTime() > dayAgo);
}

/** The next local receipt number for this phone: a short device tag and a counter, never the server's. */
export function localNumber(deviceTag: string, counter: number): string {
  return `${deviceTag}-${String(counter).padStart(4, '0')}`;
}
