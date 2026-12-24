/**
 * Keeps a till (the phone app, the desktop app) working without a connection:
 *  - a local copy of products, prices, stock, locations, registers and customers, refreshed from the
 *    server's change feeds (all in one request) every TIMING.catalogRefresh while online, plus the
 *    accepted currencies with their rates and today's sales list;
 *  - an outbox of work done offline (sales, expenses, cash in/out, quotes), sent (in order, safe to
 *    resend) every TIMING.engineTick;
 *  - sales parked on this device, kept until they are taken up again;
 *  - an "online" flag the screens follow, set from real requests, a server check every round while
 *    offline, and online only after TIMING.serverCheckWhenIdle without any other contact.
 * Everything is saved on the device, so closing the app or a flat battery loses nothing.
 */
import type { Api } from '../api';
import type { AuthManager } from '../auth';
import { checkHealth } from '../client';
import { ApiError, NetworkError } from '../http';
import { d } from '../money';
import { TIMING } from '../timing';
import type { Product, Sale } from '../types';
import { FEEDS, applyPage, emptyCatalog, toProducts, type Catalog, type Feed, type TodaySale } from './catalog';
import { applyResults, localNumber, nextBatch, type OutboxOp } from './outbox';


/** Which permission each feed needs; a role without it simply does not keep that copy. */
const FEED_PERMISSION: Record<Feed, string> = {
  locations: 'products.view', products: 'products.view', variants: 'products.view', stock: 'inventory.view', registers: 'cash_register.view',
  customers: 'customers.view',
};

/** A sale parked on this device (offline, or by choice): the cart as the till keeps it, to take up again. */
export interface ParkedCart {
  id: string;
  at: string;
  user_name: string;
  /** e.g. "3 items · Moyo Builders" */
  label: string;
  total: string;
  currency: string;
  /** the till's own cart data (lines, customer, currency), opaque to the engine */
  cart: unknown;
}

const lightSale = (s: Sale): TodaySale => ({
  id: s.id, sale_number: s.sale_number, status: s.status, customer_id: s.customer_id, location_id: s.location_id, currency_code: s.currency_code,
  total_amount: s.total_amount, completed_at: s.completed_at, created_at: s.created_at, payment_methods: [...new Set((s.payments ?? []).map((p) => p.payment_method))],
});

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
  /** register id → the open shift's id when last seen online (cash in/out and till expenses offline) */
  sessions: Record<string, number>;
  /** sales parked on this device */
  parked: ParkedCart[];
}

export class OfflineEngine {
  private state: OfflineState = { online: true, loaded: false, syncing: false, catalogAt: null, outbox: [], lastError: null, shifts: {}, sessions: {}, parked: [] };
  private catalog: Catalog = emptyCatalog();
  private productsCache: Product[] | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPull = 0;
  /** when a request last reached the server (any request: the screens report theirs) */
  private lastContact = 0;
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
    const [cat, box, meta, parkedRaw] = await Promise.all([
      this.settings.get(this.key('catalog')), this.settings.get(this.key('outbox')), this.settings.get(this.key('meta')), this.settings.get(this.key('parked')),
    ]);
    let parked: ParkedCart[] = [];
    try {
      parked = parkedRaw ? (JSON.parse(parkedRaw) as ParkedCart[]) : [];
    } catch { /* an unreadable list must not stop the till */ }
    try {
      const c = cat ? (JSON.parse(cat) as Catalog) : null;
      if (c?.version === 1) this.catalog = c;
    } catch { /* a damaged copy is rebuilt from the server */ }
    let outbox: OutboxOp[] = [];
    try {
      outbox = box ? (JSON.parse(box) as OutboxOp[]) : [];
    } catch { /* keep going: an unreadable outbox must not stop the till */ }
    try {
      const m = meta ? (JSON.parse(meta) as { deviceTag: string; counter: number; shifts?: Record<string, boolean>; sessions?: Record<string, number> }) : null;
      this.deviceTag = m?.deviceTag ?? '';
      this.counter = m?.counter ?? 0;
      if (m?.shifts) this.state = { ...this.state, shifts: m.shifts };
      if (m?.sessions) this.state = { ...this.state, sessions: m.sessions };
    } catch { /* new tag below */ }
    if (!this.deviceTag) {
      this.deviceTag = Array.from({ length: 3 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join('');
      await this.saveMeta();
    }
    this.productsCache = null;
    this.set({ loaded: true, outbox, parked, catalogAt: this.catalog.syncedAt });
  }

  private saveMeta() {
    return this.settings.set(this.key('meta'), JSON.stringify({ deviceTag: this.deviceTag, counter: this.counter, shifts: this.state.shifts, sessions: this.state.sessions }));
  }
  private saveOutbox(outbox: OutboxOp[]) {
    this.set({ outbox });
    return this.settings.set(this.key('outbox'), JSON.stringify(outbox));
  }

  start() {
    if (this.timer) return;
    if (this.auth.getState().offline) this.markOffline();
    this.timer = setInterval(() => void this.tick(), TIMING.engineTick);
    void this.tick();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  /** The app went to the background (phone in a pocket): no rounds until `resume`. */
  pause() {
    this.stop();
  }
  /** Back in front: a round now (send what waited, catch up if due), then the usual rhythm. */
  resume() {
    if (this.auth.getState().status === 'signed_in') this.start();
  }

  /** A request failed because the server could not be reached. */
  markOffline(reason = 'Cannot reach the server') {
    if (this.state.online) this.set({ online: false, lastError: reason });
  }
  /** A request just worked. */
  markOnline() {
    this.lastContact = Date.now();
    if (!this.state.online) {
      this.set({ online: true, lastError: null });
      void this.tick();
    }
  }

  /** Remember whether a register's shift is open (and which shift), for cash while offline. */
  noteShift(registerId: number, open: boolean, sessionId?: number | null) {
    const sessions = { ...this.state.sessions };
    if (open && sessionId) sessions[registerId] = sessionId;
    if (!open) delete sessions[registerId];
    if (this.state.shifts[registerId] === open && this.state.sessions[registerId] === sessions[registerId]) return;
    this.set({ shifts: { ...this.state.shifts, [registerId]: open }, sessions });
    void this.saveMeta();
  }

  /** Parks a cart on this device. */
  async park(cart: Omit<ParkedCart, 'id' | 'at'>): Promise<ParkedCart> {
    const p: ParkedCart = { ...cart, id: `${this.deviceTag}-${Date.now().toString(36)}`, at: new Date().toISOString() };
    const parked = [p, ...this.state.parked];
    this.set({ parked });
    await this.settings.set(this.key('parked'), JSON.stringify(parked));
    return p;
  }
  /** Takes a parked cart off the list (it was taken up again, or thrown away). */
  async unpark(id: string) {
    const parked = this.state.parked.filter((p) => p.id !== id);
    this.set({ parked });
    await this.settings.set(this.key('parked'), JSON.stringify(parked));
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
      if (sent) this.lastContact = Date.now();
      if (force || Date.now() - this.lastPull > TIMING.catalogRefresh || !this.catalog.syncedAt) {
        await this.pull();
        this.lastContact = Date.now();
      } else if (!sent && Date.now() - this.lastContact >= TIMING.serverCheckWhenIdle) {
        // nothing has reached the server for a while: a light check, so a dropped connection shows
        const h = await checkHealth(this.baseUrl).catch(() => ({ ok: false }));
        if (!h.ok) {
          this.markOffline();
          return;
        }
        this.lastContact = Date.now();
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
    // All feeds (and the VAT rates) in one request; feeds with more pages are asked again.
    const vat = !!this.auth.getState().user?.company.vat_registered;
    let wanted: Feed[] = FEEDS.filter((f) => can(FEED_PERMISSION[f]));
    let first = true;
    let retried = false;
    while (wanted.length || (first && vat)) {
      const cursors = Object.fromEntries(wanted.map((f) => [f, c.cursors[f] ?? null]));
      let res;
      try {
        res = await this.api.sync.pullMany(cursors, { taxRates: first && vat });
      } catch (e) {
        if (e instanceof ApiError && e.code === 'INVALID_CURSOR') {
          // a stale cursor: start those feeds again from the beginning
          if (retried) throw e;
          retried = true;
          c = { ...c, cursors: Object.fromEntries(Object.entries(c.cursors).filter(([k]) => !wanted.includes(k as Feed))) };
          continue;
        }
        throw e;
      }
      if (res.tax_rates) c = { ...c, taxRates: res.tax_rates };
      const more: Feed[] = [];
      for (const feed of wanted) {
        const page = res.feeds[feed];
        if (!page) continue;
        c = applyPage(c, feed, page.items);
        c = { ...c, cursors: { ...c.cursors, [feed]: page.next_cursor } };
        if (page.has_more) more.push(feed);
      }
      wanted = more;
      first = false;
    }
    // the rest is useful but not essential: a failure here must not lose the feeds just pulled
    try {
      const cs = await this.api.currencies.get();
      c = { ...c, currencies: { base: cs.base_currency, items: cs.currencies, at: new Date().toISOString() } };
    } catch (e) {
      if (e instanceof NetworkError) throw e;
    }
    if (can('sales.view')) {
      try {
        const page = await this.api.sales.page({ today: true, status: 'completed', page: 0, pageSize: 200 });
        const now = new Date();
        const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        c = { ...c, todaySales: { day, at: now.toISOString(), items: page.items.map(lightSale) } };
      } catch (e) {
        if (e instanceof NetworkError) throw e;
      }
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
    if (op.op_type !== 'sale.checkout') {
      void this.tick();
      return;
    }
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
