/**
 * Keeps a till (the phone app, the desktop app) working without a connection:
 *  - a local copy of products, prices, stock, locations and registers, refreshed from the server's
 *    change feeds every minute while online;
 *  - an outbox of sales made offline, sent (in order, safe to resend) as soon as the server answers;
 *  - an "online" flag the screens follow, set from real requests and a health check while offline.
 * Everything is saved on the device, so closing the app or a flat battery loses nothing.
 */
import type { Api } from '../api';
import type { AuthManager } from '../auth';
import { checkHealth } from '../client';
import { ApiError, NetworkError } from '../http';
import { d } from '../money';
import type { Product } from '../types';
import { FEEDS, applyPage, emptyCatalog, toProducts, type Catalog, type Feed } from './catalog';
import { applyResults, localNumber, nextBatch, type OutboxOp } from './outbox';

const PULL_EVERY_MS = 60_000;
const TICK_MS = 15_000;

/** Which permission each feed needs; a role without it simply does not keep that copy. */
const FEED_PERMISSION: Record<Feed, string> = {
  locations: 'products.view', products: 'products.view', variants: 'products.view', stock: 'inventory.view', registers: 'cash_register.view',
};

/** Where the engine keeps its copy and outbox: AsyncStorage on the phone, localStorage on the desktop. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface OfflineState {
  online: boolean;
  loaded: boolean;
  syncing: boolean;
  catalogAt: string | null;
  outbox: OutboxOp[];
  lastError: string | null;
  /** register id → whether its shift was open when last seen online */
  shifts: Record<string, boolean>;
}

export class OfflineEngine {
  private state: OfflineState = { online: true, loaded: false, syncing: false, catalogAt: null, outbox: [], lastError: null, shifts: {} };
  private catalog: Catalog = emptyCatalog();
  private productsCache: Product[] | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPull = 0;
  private busy: Promise<void> | null = null;
  private deviceTag = '';
  /** called after the server accepted operations, so screens can refresh their figures */
  onApplied: (() => void) | null = null;
  private counter = 0;

  constructor(
    private readonly api: Api,
    private readonly auth: AuthManager,
    private readonly baseUrl: string,
    private readonly companyId: string,
    private readonly deviceLabel: string,
    private readonly settings: KeyValueStore,
  ) {}

  private key(k: string) {
    return `chimppos.offline.${this.companyId}.${k}`;
  }

  readonly getState = () => this.state;
  readonly subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  private set(patch: Partial<OfflineState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** The local copy, shaped like the API's products. */
  products(): Product[] {
    this.productsCache ??= toProducts(this.catalog);
    return this.productsCache;
  }
  getCatalog(): Catalog {
    return this.catalog;
  }

  async load() {
    const [cat, box, meta] = await Promise.all([this.settings.get(this.key('catalog')), this.settings.get(this.key('outbox')), this.settings.get(this.key('meta'))]);
    try {
      const c = cat ? (JSON.parse(cat) as Catalog) : null;
      if (c?.version === 1) this.catalog = c;
    } catch { /* a damaged copy is rebuilt from the server */ }
    let outbox: OutboxOp[] = [];
    try {
      outbox = box ? (JSON.parse(box) as OutboxOp[]) : [];
    } catch { /* keep going: an unreadable outbox must not stop the till */ }
    try {
      const m = meta ? (JSON.parse(meta) as { deviceTag: string; counter: number; shifts?: Record<string, boolean> }) : null;
      this.deviceTag = m?.deviceTag ?? '';
      this.counter = m?.counter ?? 0;
      if (m?.shifts) this.state = { ...this.state, shifts: m.shifts };
    } catch { /* new tag below */ }
    if (!this.deviceTag) {
      this.deviceTag = Array.from({ length: 3 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join('');
      await this.saveMeta();
    }
    this.productsCache = null;
    this.set({ loaded: true, outbox, catalogAt: this.catalog.syncedAt });
  }

  private saveMeta() {
    return this.settings.set(this.key('meta'), JSON.stringify({ deviceTag: this.deviceTag, counter: this.counter, shifts: this.state.shifts }));
  }
  private saveOutbox(outbox: OutboxOp[]) {
    this.set({ outbox });
    return this.settings.set(this.key('outbox'), JSON.stringify(outbox));
  }

  start() {
    if (this.timer) return;
    if (this.auth.getState().offline) this.markOffline();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** A request failed because the server could not be reached. */
  markOffline(reason = 'Cannot reach the server') {
    if (this.state.online) this.set({ online: false, lastError: reason });
  }
  /** A request just worked. */
  markOnline() {
    if (!this.state.online) {
      this.set({ online: true, lastError: null });
      void this.tick();
    }
  }

  /** Remember whether a register's shift is open, for taking cash while offline. */
  noteShift(registerId: number, open: boolean) {
    if (this.state.shifts[registerId] === open) return;
    this.set({ shifts: { ...this.state.shifts, [registerId]: open } });
    void this.saveMeta();
  }

  /** One round: check the connection, send what is waiting, refresh the copy if it is due. */
  tick(force = false): Promise<void> {
    this.busy ??= this.round(force).finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  private async round(force: boolean) {
    const a = this.auth.getState();
    if (a.status !== 'signed_in' || !a.user) return;
    if (!this.state.online || a.offline) {
      const h = await checkHealth(this.baseUrl).catch(() => ({ ok: false }));
      if (!h.ok) {
        this.markOffline();
        return;
      }
      // back online: a session restored offline needs a fresh access token first
      if (this.auth.getState().offline) await this.auth.restore().catch(() => undefined);
      if (this.auth.getState().status !== 'signed_in') return;
      if (this.auth.getState().offline) {
        this.markOffline();
        return;
      }
      this.set({ online: true, lastError: null });
    }
    this.set({ syncing: true });
    try {
      const sent = await this.push();
      if (force || Date.now() - this.lastPull > PULL_EVERY_MS || !this.catalog.syncedAt) await this.pull();
      else if (!sent) {
        // nothing else reached the server this round: a light check, so a dropped connection shows quickly
        const h = await checkHealth(this.baseUrl).catch(() => ({ ok: false }));
        if (!h.ok) {
          this.markOffline();
          return;
        }
      }
      this.set({ lastError: null });
    } catch (e) {
      if (e instanceof NetworkError) this.markOffline(e.message);
      else this.set({ lastError: e instanceof Error ? e.message : String(e) });
    } finally {
      this.set({ syncing: false });
    }
  }

  /** Brings the local copy up to date (from the saved cursors: only what changed). */
  async pull() {
    const can = (p: string) => this.auth.can(p);
    let c = this.catalog;
    if (!c.units.length || !c.syncedAt) {
      const b = await this.api.sync.bootstrap();
      c = { ...c, units: b.units, currency: b.company.default_currency };
    }
    for (const feed of FEEDS) {
      if (!can(FEED_PERMISSION[feed])) continue;
      let cursor = c.cursors[feed] ?? null;
      for (;;) {
        let page;
        try {
          page = await this.api.sync.pull(feed, cursor, 1000);
        } catch (e) {
          if (e instanceof ApiError && e.code === 'INVALID_CURSOR') {
            cursor = null;
            continue;
          }
          throw e;
        }
        c = applyPage(c, feed, page.items);
        cursor = page.next_cursor;
        c = { ...c, cursors: { ...c.cursors, [feed]: cursor } };
        if (!page.has_more) break;
      }
    }
    if (this.auth.getState().user?.company.vat_registered) {
      c = { ...c, taxRates: await this.api.tax.rates() };
    }
    c = { ...c, syncedAt: new Date().toISOString() };
    this.catalog = c;
    this.productsCache = null;
    this.lastPull = Date.now();
    await this.settings.set(this.key('catalog'), JSON.stringify(c));
    this.set({ catalogAt: c.syncedAt });
  }

  /** Sends this user's waiting operations, in order. True when anything was sent. */
  async push(): Promise<boolean> {
    const user = this.auth.getState().user;
    if (!user) return false;
    let sent = false;
    for (;;) {
      const batch = nextBatch(this.state.outbox, user.user_id, 100);
      if (!batch.length) return sent;
      sent = true;
      const res = await this.api.sync.push(`${this.deviceLabel} ${this.deviceTag}`.trim(), batch.map(({ client_op_id, op_type, client_created_at, payload }) => ({ client_op_id, op_type, client_created_at, payload })));
      const before = this.state.outbox;
      await this.saveOutbox(applyResults(before, res.results));
      // a draft left by an online attempt that lost its connection is not needed now
      for (const r of res.results) {
        const op = before.find((o) => o.client_op_id === r.client_op_id);
        const saleId = (r.result as { sale_id?: number } | null)?.sale_id;
        if (op?.draft_sale_id && (r.status === 'applied' || r.status === 'duplicate') && saleId !== op.draft_sale_id) {
          void this.api.sales.cancel(op.draft_sale_id).catch(() => undefined);
        }
      }
      if (res.results.some((r) => r.status === 'applied' || r.status === 'duplicate')) this.onApplied?.();
      // anything still pending was a transient failure: try again next round
      if (res.results.some((r) => r.status === 'error' || r.status === 'in_progress')) return sent;
    }
  }

  /** The next receipt number for a sale made on this phone. */
  async nextNumber(): Promise<string> {
    this.counter += 1;
    await this.saveMeta();
    return localNumber(this.deviceTag, this.counter);
  }

  /** Keeps an operation made offline and tries to send it straight away. */
  async record(op: OutboxOp) {
    await this.saveOutbox([...this.state.outbox, op]);
    // the copy's stock goes down too, so the phone's own figures stay sensible until the next pull
    const p = op.payload as { location_id?: number; items?: { variant_id: number; quantity: string }[] };
    if (op.op_type === 'sale.checkout' && p.location_id && p.items) {
      const stock = { ...this.catalog.stock };
      for (const i of p.items) {
        const k = `${p.location_id}:${i.variant_id}`;
        if (stock[k]) stock[k] = { ...stock[k], quantity_on_hand: d(stock[k].quantity_on_hand).minus(d(i.quantity)).toFixed() };
      }
      this.catalog = { ...this.catalog, stock };
    }
    void this.tick();
  }

  /** Rejected operations are on the server for a manager: forget the phone's copy of them. */
  async clearRejected() {
    await this.saveOutbox(this.state.outbox.filter((o) => o.status !== 'rejected'));
  }
}
