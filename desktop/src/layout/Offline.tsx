/**
 * What the desktop shows about working without a connection: a badge in the top bar, a banner while
 * offline, and Settings → Working offline (the copy of the products, sales waiting to be sent, and
 * any the server would not accept).
 */
import { formatDateTime, type OutboxOp } from '@chimppos/core';
import { Link } from 'react-router-dom';
import { localStore, useAuth, useOffline } from '../lib/session';
import { useEffect, useState } from 'react';
import { useMoneyIn } from '../lib/currency';
import { Alert, Badge, Button, Card } from '../ui';

const pending = (ops: OutboxOp[]) => ops.filter((o) => o.status === 'pending');
const rejected = (ops: OutboxOp[]) => ops.filter((o) => o.status === 'rejected');

export function OfflineStatus() {
  const off = useOffline();
  if (!off.capable) return null;
  const waiting = pending(off.outbox).length;
  const stuck = rejected(off.outbox).length;
  return (
    <div className="row" data-testid="offline-status">
      {!off.online ? (
        <Link to="/settings" className="plain-link"><Badge tone="warn">Offline{waiting ? ` · ${waiting} waiting` : ''}</Badge></Link>
      ) : waiting > 0 ? (
        <Link to="/settings" className="plain-link"><Badge tone="info">Sending {waiting} sale{waiting === 1 ? '' : 's'}…</Badge></Link>
      ) : null}
      {stuck > 0 && <Link to="/settings" className="plain-link"><Badge tone="danger">{stuck} not accepted</Badge></Link>}
    </div>
  );
}

export function OfflineBanner() {
  const off = useOffline();
  if (!off.capable || off.online) return null;
  return (
    <div className="offline-banner" role="status" data-testid="offline-banner">
      No connection to the server. Working from this computer’s copy{off.catalogAt ? ` (updated ${formatDateTime(off.catalogAt)})` : ''}: selling,
      parked sales, cash in/out, expenses and new quotes are saved here and sent when the connection is back; products, stock and today’s
      sales can be looked up. Other pages need the connection.
    </div>
  );
}

const OP_LABEL: Record<string, string> = { 'sale.checkout': 'Sale', 'expense.create': 'Expense', 'cash.movement': 'Cash in/out', 'quote.create': 'Quote', 'stock.adjust': 'Stock', 'customer.payment': 'Payment' };

export function WorkingOfflineCard() {
  const off = useOffline();
  const { user } = useAuth();
  const moneyIn = useMoneyIn();
  if (!off.capable) return null;
  const waiting = pending(off.outbox);
  const stuck = rejected(off.outbox);
  const copy = off.engine.getCatalog();
  const products = Object.keys(copy.products).length;
  const customers = Object.keys(copy.customers ?? {}).length;
  const [kept, setKept] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void localStore.describe().then((w) => live && setKept(w));
    return () => { live = false; };
  }, []);
  return (
    <Card title="Working offline">
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          If the server cannot be reached, this computer carries on from its own copy of the products, stock, customers and exchange
          rates: selling (also to customers on account, and in other currencies), parking sales, cash in and out, expenses and new
          quotes. Products, stock and today’s sales can be looked up. Everything is sent when the connection is back. Cash needs the
          register’s shift to have been open when the server was last reached.
        </p>
        <div className="form-grid">
          <div><div className="muted">Connection</div><strong data-testid="offline-connection">{off.online ? 'Connected' : 'Offline'}</strong></div>
          <div><div className="muted">Copy of the products</div><strong data-testid="offline-copy">{off.catalogAt ? `${products} product${products === 1 ? '' : 's'}${customers ? `, ${customers} customer${customers === 1 ? '' : 's'}` : ''}, updated ${formatDateTime(off.catalogAt)}` : 'Not made yet'}</strong></div>
        </div>
        {kept && <div className="muted" style={{ fontSize: 13 }} data-testid="offline-kept">Kept in: <span className="mono">{kept}</span></div>}
        {off.lastError && off.online && <Alert tone="info">Last attempt: {off.lastError}</Alert>}
        <div className="spread">
          <strong data-testid="offline-waiting">{waiting.length ? `${waiting.length} ${waiting.every((o) => o.op_type === 'sale.checkout') ? `sale${waiting.length === 1 ? '' : 's'}` : `item${waiting.length === 1 ? '' : 's'}`} waiting to be sent` : 'Nothing waiting to be sent'}</strong>
          <Button small loading={off.syncing} onClick={() => void off.engine.tick(true)}>{off.online ? 'Send and update now' : 'Try now'}</Button>
        </div>
        {waiting.length > 0 && (
          <table className="table">
            <thead><tr><th>What</th><th>Receipt</th><th>Made</th><th>By</th><th className="right">Total</th></tr></thead>
            <tbody>
              {waiting.map((o) => (
                <tr key={o.client_op_id}>
                  <td>{OP_LABEL[o.op_type] ?? o.op_type}</td><td className="mono">{o.local_number}</td><td>{formatDateTime(o.client_created_at)}</td>
                  <td>{o.user_name}{o.user_id !== user?.user_id ? ' (sent when they sign in)' : ''}</td><td className="right">{moneyIn(o.total, o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {stuck.length > 0 && (
          <>
            <Alert>
              {stuck.length} offline sale{stuck.length === 1 ? ' was' : 's were'} not accepted by the server. A manager can review {stuck.length === 1 ? 'it' : 'them'} under
              {' '}<Link to="/sync">Administration → Sync issues</Link> (record, retry or dismiss).
            </Alert>
            <table className="table" aria-label="Not accepted">
              <thead><tr><th>Receipt</th><th>Made</th><th>Why</th><th className="right">Total</th></tr></thead>
              <tbody>
                {stuck.map((o) => (
                  <tr key={o.client_op_id}>
                    <td className="mono">{o.local_number}</td><td>{formatDateTime(o.client_created_at)}</td>
                    <td data-testid="rejected-reason">{o.error?.message ?? 'Refused'}</td><td className="right">{moneyIn(o.total, o.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div><Button small onClick={() => void off.engine.clearRejected()}>Clear this list</Button></div>
          </>
        )}
      </div>
    </Card>
  );
}

/** Sales this person made offline that are not sent yet: signing out would hold them until they sign in again. */
export function useMyWaiting() {
  const off = useOffline();
  const { user } = useAuth();
  return off.capable ? pending(off.outbox).filter((o) => o.user_id === user?.user_id).length : 0;
}
