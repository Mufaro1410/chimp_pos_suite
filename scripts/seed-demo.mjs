#!/usr/bin/env node
// ChimpPOS demo data: creates a NEW, fully stocked demo shop with a month of trading history.
//
//   node scripts/seed-demo.mjs                 # backend running on 127.0.0.1:3000
//   node scripts/seed-demo.mjs --days 60 --name "My Test Shop"
//   node scripts/seed-demo.mjs --from 2026-11-01   # every day from 1 November to today
//   node scripts/seed-demo.mjs --no-history    # only today's trading (no database access needed)
//   node scripts/seed-demo.mjs --kind hardware # or groceries (= minimart, the default), onestop, clothing,
//                                              # coffee, bolts, books, gifts
//   node scripts/seed-demo.mjs --kind coffee --setup-only --name "Client's Coffee"
//                     # a shop for a client to trade in for real: products, stock, suppliers, customers, staff
//                     # and tills, but no made-up sales (no database access needed)
//   --owner "Grace Moyo" --email grace@example.com   the client's own name and email for the owner
//   --password ...        the first password for every user (at least 15 characters)
//
// Everything goes through the API, so stock, cash, accounts, VAT and fiscal receipts are all
// worked out by the server exactly as in real use. The API always stamps "now", so to build
// history each trading day is created live and then that day's rows (for this new shop only)
// are moved back to the right date and spread over trading hours with psql. That step reads
// DATABASE_URL from backend/.env (or --db / the DATABASE_URL environment variable).
// Today is traded live with the built-in ZIMRA FDMS simulator switched on.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { KINDS } from './demo-profiles.mjs';

/* ------------------------------------------------------------------ options */
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const API = (opt('api', process.env.CHIMP_API ?? 'http://127.0.0.1:3000')).replace(/\/$/, '');
const SETUP_ONLY = argv.includes('--setup-only');
// --from 2026-11-01: trade every day from that date up to today (instead of --days)
function daysSince(from) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from ?? '');
  if (!m) { console.error(`--from needs a date like 2026-11-01, not ${from}`); process.exit(1); }
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Harare' }));
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - start) / 86400000);
  if (d < 1 || d > 120) { console.error(`--from must be 1 to 120 days ago (it is ${d})`); process.exit(1); }
  return d;
}
const DAYS = argv.includes('--no-history') || SETUP_ONLY ? 0 : opt('from') ? daysSince(opt('from')) : Number(opt('days', '30'));
const KIND = opt('kind', 'minimart');
const PASSWORD = opt('password', 'ChimpDemo-2026!');
const TZ = 'Africa/Harare';
const SEED = Number(opt('seed', '2026'));

function databaseUrl() {
  if (opt('db')) return opt('db');
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const env = new URL('../backend/.env', import.meta.url).pathname;
  if (existsSync(env)) {
    const line = readFileSync(env, 'utf8').split('\n').find((l) => l.startsWith('DATABASE_URL='));
    if (line) return line.slice('DATABASE_URL='.length).trim().replace(/^["']|["']$/g, '');
  }
  return null;
}
const DB = DAYS > 0 ? databaseUrl() : null;
// The demo shop is for development databases. A hosted one (Supabase staging, say) needs --allow-hosted,
// and the API must then be that same server.
function isLocal(url) {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return h === '' || h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch {
    return false;
  }
}
const apiHost = new URL(API).hostname;
if ((DB && !isLocal(DB)) || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(apiHost)) {
  if (!process.argv.includes('--allow-hosted')) {
    console.error('This database or server is not on this computer. The demo shop is meant for development databases;');
    console.error('for a staging copy run again with --allow-hosted. Never run it against the database real shops use.');
    process.exit(1);
  }
}
if (DAYS > 0 && !DB) {
  console.error('History needs database access: set DATABASE_URL, pass --db, or run with --no-history.');
  process.exit(1);
}
const sql = (q) => execFileSync('psql', [DB, '-v', 'ON_ERROR_STOP=1', '-Atqc', q], { encoding: 'utf8' }).trim();

/* -------------------------------------------------------------- random */
let s = SEED >>> 0;
const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const chance = (p) => rnd() < p;
const weighted = (xs, w) => { const tot = xs.reduce((a, x) => a + w(x), 0); let r = rnd() * tot; for (const x of xs) { r -= w(x); if (r <= 0) return x; } return xs[xs.length - 1]; };
const money = (n) => (Math.round(n * 100) / 100).toFixed(2);
const key = () => randomUUID();

/* --------------------------------------------------------------- api */
let calls = 0;
async function api(token, path, { method = 'GET', body } = {}) {
  calls++;
  const r = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) {
    const e = new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
    e.status = r.status;
    throw e;
  }
  return text ? JSON.parse(text) : null;
}
const get = (t, p) => api(t, p);
const post = (t, p, body = {}) => api(t, p, { method: 'POST', body });
const put = (t, p, body) => api(t, p, { method: 'PUT', body });
const patch = (t, p, body) => api(t, p, { method: 'PATCH', body });
const list = (r) => (Array.isArray(r) ? r : r.items ?? r.data ?? []);

/* ------------------------------------------------------------ catalogue */
// [category, name, [[variant, unit, price, cost, sku]], VAT code, popularity, opening stock, supplier]
const MINIMART_CATALOGUE = [
  ['Groceries', 'Roller Meal', [['10kg', 'each', 9.5, 7.8], ['5kg', 'each', 5.0, 4.1]], 'B', 7, 60, 'farm'],
  ['Groceries', 'White Sugar', [['2kg', 'each', 2.8, 2.2]], 'A', 6, 60, 'whole'],
  ['Groceries', 'Cooking Oil', [['2L', 'each', 4.5, 3.6], ['750ml', 'each', 1.9, 1.45]], 'A', 6, 50, 'whole'],
  ['Groceries', 'Long Grain Rice', [['2kg', 'each', 3.2, 2.5]], 'A', 4, 40, 'whole'],
  ['Groceries', 'Cake Flour', [['2kg', 'each', 2.4, 1.85]], 'A', 3, 30, 'farm'],
  ['Groceries', 'Table Salt', [['1kg', 'each', 0.6, 0.4]], 'A', 2, 40, 'whole'],
  ['Groceries', 'Soya Chunks', [['500g', 'each', 1.5, 1.05]], 'A', 3, 40, 'whole'],
  ['Groceries', 'Baked Beans', [['410g', 'each', 1.3, 0.95]], 'A', 4, 48, 'whole'],
  ['Groceries', 'Peanut Butter', [['400g', 'each', 2.5, 1.85]], 'A', 3, 30, 'whole'],
  ['Groceries', 'Dried Kapenta', [['500g', 'each', 4.0, 3.0]], 'B', 2, 20, 'farm'],
  ['Bakery', 'White Bread Loaf', [['700g', 'each', 1.1, 0.85]], 'B', 10, 40, 'bakery'],
  ['Bakery', 'Brown Bread Loaf', [['700g', 'each', 1.2, 0.92]], 'B', 4, 20, 'bakery'],
  ['Bakery', 'Buns', [['6-pack', 'pack', 1.5, 1.05]], 'A', 4, 24, 'bakery'],
  ['Dairy', 'Fresh Milk', [['1L', 'each', 1.2, 0.9], ['500ml', 'each', 0.65, 0.48]], 'B', 8, 48, 'dairy'],
  ['Dairy', 'Eggs', [['Tray of 30', 'each', 5.5, 4.3], ['Half dozen', 'each', 1.3, 1.0]], 'B', 5, 25, 'dairy'],
  ['Dairy', 'Butter', [['500g', 'each', 4.8, 3.7]], 'A', 2, 15, 'dairy'],
  ['Dairy', 'Drinking Yoghurt', [['500ml', 'each', 1.6, 1.15]], 'A', 3, 24, 'dairy'],
  ['Beverages', 'Cola', [['500ml', 'each', 0.8, 0.55], ['2L', 'each', 2.0, 1.5]], 'A', 9, 96, 'drinks'],
  ['Beverages', 'Orange Squash', [['2L', 'each', 4.5, 3.4]], 'A', 4, 30, 'drinks'],
  ['Beverages', 'Mineral Water', [['500ml', 'each', 0.5, 0.3], ['5L', 'each', 1.8, 1.3]], 'A', 6, 96, 'drinks'],
  ['Beverages', 'Maheu', [['500ml', 'each', 0.9, 0.65]], 'A', 5, 48, 'drinks'],
  ['Beverages', 'Tea Bags', [['100s', 'box', 2.8, 2.05]], 'A', 3, 24, 'whole'],
  ['Beverages', 'Instant Coffee', [['100g', 'each', 4.2, 3.2]], 'A', 1, 12, 'whole'],
  ['Fresh produce', 'Tomatoes', [['Loose', 'kg', 1.5, 0.9]], 'B', 6, 40, 'farm'],
  ['Fresh produce', 'Onions', [['Loose', 'kg', 1.2, 0.75]], 'B', 5, 40, 'farm'],
  ['Fresh produce', 'Potatoes', [['Loose', 'kg', 1.1, 0.7]], 'B', 5, 60, 'farm'],
  ['Fresh produce', 'Bananas', [['Loose', 'kg', 1.3, 0.8]], 'B', 4, 30, 'farm'],
  ['Fresh produce', 'Covo (rape)', [['Bundle', 'each', 0.5, 0.25]], 'B', 5, 40, 'farm'],
  ['Household', 'Laundry Bar Soap', [['1kg', 'each', 1.8, 1.3]], 'A', 4, 40, 'house'],
  ['Household', 'Washing Powder', [['2kg', 'each', 4.5, 3.4], ['500g', 'each', 1.3, 0.95]], 'A', 4, 30, 'house'],
  ['Household', 'Dishwashing Liquid', [['750ml', 'each', 2.2, 1.6]], 'A', 3, 24, 'house'],
  ['Household', 'Candles', [['6-pack', 'pack', 1.5, 1.05]], 'A', 3, 30, 'house'],
  ['Household', 'Matches', [['10-pack', 'pack', 0.6, 0.4]], 'A', 3, 40, 'house'],
  ['Household', 'Paraffin', [['Per litre', 'l', 1.4, 1.1]], 'C', 3, 80, 'house'],
  ['Toiletries', 'Toothpaste', [['100ml', 'each', 1.7, 1.2]], 'A', 3, 30, 'house'],
  ['Toiletries', 'Bath Soap', [['175g', 'each', 0.9, 0.6]], 'A', 4, 48, 'house'],
  ['Toiletries', 'Petroleum Jelly', [['250ml', 'each', 2.0, 1.45]], 'A', 2, 24, 'house'],
  ['Toiletries', 'Toilet Paper', [['4-pack', 'pack', 2.4, 1.75]], 'A', 4, 36, 'house'],
  ['Toiletries', 'Sanitary Pads', [['10s', 'pack', 1.8, 1.3]], 'B', 2, 24, 'house'],
];

const MINIMART_SUPPLIERS = {
  whole: { name: 'Harare Wholesale Foods (demo)', contact_person: 'Tapiwa Marufu', phone: '0242 700 101', payment_terms_days: 30, tax_number: '2001000101', every: 7 },
  farm: { name: 'Mbare Fresh Produce & Grain (demo)', contact_person: 'Memory Zhou', phone: '0772 100 200', payment_terms_days: 7, tax_number: '2001000202', every: 3 },
  bakery: { name: 'Sunrise Bakery (demo)', contact_person: 'Joseph Banda', phone: '0773 300 400', payment_terms_days: 7, tax_number: '2001000303', every: 2 },
  dairy: { name: 'Highveld Dairy Distributors (demo)', contact_person: 'Ruvimbo Shumba', phone: '0712 500 600', payment_terms_days: 14, tax_number: '2001000404', every: 3 },
  drinks: { name: 'Bulawayo Beverages Distributors (demo)', contact_person: 'Sipho Dube', phone: '0292 880 990', payment_terms_days: 30, tax_number: '2001000505', every: 7 },
  house: { name: 'City Household Supplies (demo)', contact_person: 'Grace Mlambo', phone: '0242 333 444', payment_terms_days: 30, tax_number: '2001000606', every: 10 },
};

const MINIMART_CUSTOMERS = [
  { name: 'Tendai Moyo', phone: '0772 111 222', credit: 50, terms: 14 },
  { name: 'Rudo Chikwanha', phone: '0773 222 333' },
  { name: 'Blessing Ncube', phone: '0712 333 444', credit: 80, terms: 30 },
  { name: 'Nyasha Mapfumo', phone: '0774 444 555' },
  { name: 'Kudzai Sibanda', phone: '0775 555 666', email: 'kudzai.s@example.com' },
  { name: 'Farai Dube', phone: '0776 666 777' },
  { name: 'Sunrise Crèche (demo)', phone: '0242 444 555', address: '12 Mutare Road, Harare', tax_number: '2002000111', credit: 300, terms: 30, business: true },
  { name: 'Mbare Clinic Canteen (demo)', phone: '0242 555 666', address: 'Mbare, Harare', tax_number: '2002000222', credit: 250, terms: 30, business: true },
];

const minimart = {
  shopName: 'Demo: Chimp Mini Mart', businessType: 'Grocery & convenience',
  description: 'Neighbourhood grocery store: demo data for trying ChimpPOS.',
  email: 'hello@chimp-minimart.example', phone: '0242 123 456', address: '45 Seke Road, Hatfield', city: 'Harare',
  ownerName: 'Tariro Mutasa', staff: [['Farai Chirwa', 'manager'], ['Chipo Ndlovu', 'chipo'], ['Tinashe Gumbo', 'tinashe']],
  skuPrefix: 'CM',
  salesPerDay: { quiet: [14, 24], busy: [26, 38], live: [8, 14] },
  basketSizes: { 1: 30, 2: 25, 3: 18, 4: 12, 5: 8, 6: 5, 8: 2 },
  payments: { cash: 55, mobile_money: 32, card: 13 },
  accountShare: 0.8,
  rent: '450.00', wages: '620.00',
  transport: ['Kombi fare to wholesaler', 'Delivery bike fuel', 'Taxi for stock pickup'],
  catalogue: MINIMART_CATALOGUE, suppliers: MINIMART_SUPPLIERS, customers: MINIMART_CUSTOMERS,
};
const groceries = { ...minimart, shopName: 'Demo: Chimp Groceries', businessType: 'Groceries' };
const PROFILE = { minimart, groceries, ...KINDS }[KIND];
if (!PROFILE) {
  console.error(`Unknown --kind ${KIND}: use groceries (minimart), ${Object.keys(KINDS).join(', ')}.`);
  process.exit(1);
}
const SHOP = opt('name', PROFILE.shopName);
const CATALOGUE = PROFILE.catalogue;
const SUPPLIERS = PROFILE.suppliers;
const CUSTOMERS = PROFILE.customers;

/* ---------------------------------------------------------- moving days */
// Tables whose rows a trading day creates or changes. Auth, sync, fiscal and audit-log rows are never
// touched (the audit log keeps the real time the demo was generated).
//
// Posted sales, payments and invoices are protected by immutability triggers. Only for this brand-new
// demo shop's rows, and only inside one transaction, those triggers are switched off and back on
// (ALTER TABLE … DISABLE/ENABLE TRIGGER is transactional and locks the table, so no other connection
// ever sees them off). Use this on development databases only.
const SHIFT = {
  cash_movements: ['created_at'], cash_register_sessions: ['opened_at', 'closed_at'],
  cash_registers: ['created_at', 'updated_at'], categories: ['created_at', 'updated_at'], customers: ['created_at', 'updated_at'],
  customer_allocation_reversals: ['created_at'], customer_credit_note_reversals: ['created_at'], customer_credit_notes: ['created_at'],
  customer_payment_allocations: ['created_at'], customer_payment_reversals: ['created_at'], customer_payments: ['received_at'],
  expenses: ['created_at', 'updated_at', 'voided_at', '@expense_date'], goods_receipt_items: ['created_at'], goods_receipts: ['created_at', 'received_at'],
  inventory_locations: ['created_at', 'updated_at'], product_variants: ['created_at', 'updated_at'], products: ['created_at', 'updated_at', 'archived_at'],
  purchase_order_items: ['created_at', 'updated_at'], purchase_orders: ['created_at', 'updated_at', 'submitted_at', 'cancelled_at', '@order_date', '@expected_delivery_date'],
  sale_items: ['created_at'], sale_payments: ['created_at'], sale_refunds: ['created_at'], sale_return_items: ['created_at'], sale_returns: ['created_at'],
  sale_voids: ['created_at'], sales: ['created_at', 'updated_at', 'completed_at', 'cancelled_at'], stock_balances: ['updated_at'], stock_movements: ['created_at'],
  supplier_allocation_reversals: ['created_at'], supplier_credit_note_reversals: ['created_at'], supplier_credit_notes: ['created_at'],
  supplier_invoices: ['created_at', 'updated_at', 'posted_at', '@invoice_date', '@due_date'], supplier_payment_allocations: ['created_at'],
  supplier_payment_reversals: ['created_at'], supplier_payments: ['paid_at'], suppliers: ['created_at', 'updated_at'], tax_rates: ['created_at', 'updated_at'],
  company_currencies: ['created_at', 'updated_at'], exchange_rates: ['effective_at', 'created_at'], cash_session_currencies: ['created_at'],
};
const ROW_MARK = { customer_payments: 'received_at', supplier_payments: 'paid_at', cash_register_sessions: 'opened_at', stock_balances: 'updated_at' };

const clock = () => sql('SELECT clock_timestamp()');
/** Moves every row of this shop stamped at/after `t0` onto `date`, spread linearly from `from` to `to` (local time). */
function moveBatch(company, t0, date, from = '07:30', to = '18:30') {
  const t1 = clock();
  const base = `((DATE '${date}' + TIME '${from}') AT TIME ZONE '${TZ}')`;
  const span = `((TIME '${to}' - TIME '${from}') / GREATEST(EXTRACT(EPOCH FROM (TIMESTAMPTZ '${t1}' - TIMESTAMPTZ '${t0}')), 1))`;
  const stmts = [];
  for (const [table, cols] of Object.entries(SHIFT)) {
    const mark = ROW_MARK[table] ?? 'created_at';
    const sets = cols.map((c) => (c.startsWith('@')
      ? `${c.slice(1)} = CASE WHEN ${mark} >= TIMESTAMPTZ '${t0}' AND ${c.slice(1)} IS NOT NULL THEN ${c.slice(1)} + (DATE '${date}' - (TIMESTAMPTZ '${t0}' AT TIME ZONE '${TZ}')::date) ELSE ${c.slice(1)} END`
      : `${c} = CASE WHEN ${c} >= TIMESTAMPTZ '${t0}' THEN ${base} + ${span} * EXTRACT(EPOCH FROM (${c} - TIMESTAMPTZ '${t0}')) ELSE ${c} END`));
    stmts.push(`ALTER TABLE ${table} DISABLE TRIGGER USER`, `UPDATE ${table} SET ${sets.join(', ')} WHERE company_id = '${company}'`, `ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
  sql(`BEGIN; ${stmts.join('; ')}; COMMIT;`);
}

/* ================================================================== main */
const t = { owner: null, manager: null, chipo: null, tinashe: null };
const log = (...a) => console.log(...a);
const started = Date.now();

log(`ChimpPOS demo data (${KIND}) → ${API}${DAYS ? ` (history: ${DAYS} days)` : ' (today only)'}`);
if (!(await fetch(`${API}/health`).then((r) => r.ok).catch(() => false))) { console.error(`The backend is not answering at ${API}/health`); process.exit(1); }

const setupT0 = DB ? clock() : null;
// --owner / --email: the client's own name and email (password resets go to that email)
const OWNER_NAME = opt('owner', PROFILE.ownerName);
const ownerEmail = opt('email', `demo-owner-${Date.now().toString(36)}@example.com`);
const reg = await post(null, '/auth/register', {
  company: { name: SHOP, business_type: PROFILE.businessType, country_code: 'ZW', timezone: TZ, locale: 'en-ZW', default_currency: 'USD' },
  owner: { name: OWNER_NAME, username: 'owner', email: ownerEmail, password: PASSWORD },
});
const company = reg.company_id;
const login = async (username) => (await post(null, '/auth/login', { company_id: company, username, password: PASSWORD })).access_token;
t.owner = await login('owner');

// shop details and VAT
const shop = await get(t.owner, '/shop');
await put(t.owner, '/shop', {
  expected_version: shop.version, name: shop.name, business_type: shop.business_type, description: PROFILE.description,
  email: PROFILE.email, phone: PROFILE.phone, address: PROFILE.address, city: PROFILE.city,
  country_code: 'ZW', timezone: TZ, locale: 'en-ZW', default_currency: 'USD',
});
const taxSettings = await get(t.owner, '/tax/settings');
await put(t.owner, '/tax/settings', { expected_version: taxSettings.version, vat_registered: true, tin: '2000123456', vat_number: '220012345', prices_include_tax: true });
const rateByCode = Object.fromEntries((await get(t.owner, '/tax/rates')).map((r) => [r.code, r.id]));

// staff
const roles = await get(t.owner, '/roles');
const roleId = (k) => roles.find((r) => r.role_key === k).id;
for (const [name, username] of PROFILE.staff) {
  const role = username === 'manager' ? 'manager' : 'cashier';
  const temp = `Temporary-${PASSWORD}`;
  await post(t.owner, '/users', { name, username, initial_password: temp, role_ids: [roleId(role)] });
  const tok = (await post(null, '/auth/login', { company_id: company, username, password: temp })).access_token;
  await post(tok, '/auth/change-password', { current_password: temp, new_password: PASSWORD });
  t[username] = await login(username);
}
log('  shop, VAT and 4 staff accounts');

// catalogue
const units = Object.fromEntries(list(await get(t.owner, '/units')).map((u) => [u.code, u]));
const loc = list(await get(t.owner, '/locations'))[0].id;
const catIds = {};
for (const c of [...new Set(CATALOGUE.map((x) => x[0]))]) catIds[c] = (await post(t.owner, '/categories', { name: c })).id;
const suppliers = {};
for (const [k, sp] of Object.entries(SUPPLIERS)) {
  const { every, ...body } = sp;
  suppliers[k] = { ...(await post(t.owner, '/suppliers', { ...body, email: null, address: 'Harare', notes: 'Demo supplier' })), every };
}
const items = []; // one per variant
let skuNo = 100;
for (const [cat, name, variants, code, pop, opening, sup, opts = {}] of CATALOGUE) {
  const [first, ...rest] = variants;
  // reorder at about a third of the usual stock, so the owner's alerts show what is running low
  const mkV = ([vn, unit, price, cost], i) => ({
    name: vn, sku: `${PROFILE.skuPrefix}${++skuNo}`, barcode: `6009${String(skuNo).padStart(9, '0')}`, unit_id: units[unit].id,
    selling_price: money(price), cost_price: money(cost), tax_rate_id: code === 'A' ? null : rateByCode[code],
    reorder_level: opts.made ? null : String(Math.max(2, Math.round(opening / (i + 1) / 3))),
  });
  // made to order (a coffee): no stock kept, so it never runs out or needs a delivery
  const p = await post(t.owner, '/products', { name, category_id: catIds[cat], track_inventory: !opts.made, variant: mkV(first, 0) });
  const pid = p.id ?? p.product?.id;
  for (const [i, v] of rest.entries()) await post(t.owner, `/products/${pid}/variants`, mkV(v, i + 1));
  const vs = await get(t.owner, `/products/${pid}/variants`);
  variants.forEach(([vn, unit, price, cost], i) => {
    const v = vs.find((x) => x.name === vn);
    const target = opts.made ? 1e9 : Math.max(6, Math.round(opening / (i + 1)));
    items.push({ id: v.id, name: `${name} ${vn}`, unit, price, cost, code, pop: pop / (i + 1), decimal: units[unit].allows_decimal, sup, target, stock: opts.made ? 1e9 : 0, made: !!opts.made, qty: opts.qty ?? null });
  });
}
for (const it of items.filter((x) => !x.made)) {
  await post(t.owner, '/inventory/adjustments', { location_id: loc, variant_id: it.id, movement_type: 'adjustment_in', quantity_delta: String(it.target), idempotency_key: key(), notes: 'Opening stock' });
  it.stock = it.target;
}
log(`  ${CATALOGUE.length} products / ${items.length} variants, ${Object.keys(suppliers).length} suppliers, opening stock`);

// customers
const customers = [];
for (const c of CUSTOMERS) {
  const cu = await post(t.owner, '/customers', { name: c.name, phone: c.phone, email: c.email ?? null, address: c.address ?? null, tax_number: c.tax_number ?? null, notes: c.business ? 'Monthly account' : null });
  if (c.credit) await patch(t.owner, `/customers/${cu.id}/credit-policy`, { expected_version: cu.version, credit_enabled: true, credit_limit: money(c.credit), payment_terms_days: c.terms });
  customers.push({ ...c, id: cu.id, owed: 0 });
}

// tills
const registers = [];
for (const [code, name] of [['T1', 'Till 1'], ['T2', 'Till 2']]) registers.push(await post(t.owner, '/cash-registers', { location_id: loc, code, name }));
// The shop also takes ZiG (ZWG); a manager sets the rate each morning (it drifts a little day to day).
let zigRate = 2650; // in hundredths: 26.50 ZWG per USD
await post(t.owner, '/currencies', { currency_code: 'ZWG', rate: (zigRate / 100).toFixed(2) });
/** A USD price in ZiG at today's rate, to the cent (half up), in exact integer maths. */
const zig = (usd) => { const v = Math.round(usd * 100) * zigRate; return ((Math.floor((v + 50) / 100)) / 100).toFixed(2); };
log(`  ${customers.length} customers, ${registers.length} tills`);

if (DB) moveBatch(company, setupT0, isoDate(-(DAYS + 1)), '08:00', '09:00');

if (SETUP_ONLY) {
  // a shop to trade in for real: fiscal receipts in practice mode until it registers its ZIMRA device
  await post(t.owner, '/fiscal/devices/simulation');
  log(`
Done in ${((Date.now() - started) / 1000).toFixed(0)}s: a shop ready to trade, with no sales yet.

  Server       ${API}
  Company ID   ${company}
  Shop         ${SHOP} (${KIND})
  Users        owner (${OWNER_NAME}, ${ownerEmail}), manager, chipo and tinashe (cashiers)
  Password     ${PASSWORD}   (same for every user: have the owner change it, and the staff theirs)

Products, opening stock, suppliers and sample customers come from the ${KIND} profile: the client can edit
them, add their own (Products → Import takes an Excel list), and delete what they don't sell.
Fiscal receipts are in practice (simulation) mode until the shop registers its ZIMRA device.`);
  process.exit(0);
}

/* ------------------------------------------------------------- trading */
function isoDate(offsetDays) {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
  now.setDate(now.getDate() + offsetDays);
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
const stats = { sales: 0, returns: 0, voids: 0, pos: 0, expenses: 0, payments: 0 };
const pendingPOs = []; // {po, sup, receiveOn}
const unpaidInvoices = []; // {sup, amount, dueDay}
const ecocashRef = () => `MP${int(100000, 999999)}.${int(1000, 9999)}.${String.fromCharCode(65 + int(0, 25))}${int(10000, 99999)}`;

function basket() {
  const lines = new Map();
  const sizes = PROFILE.basketSizes;
  const n = weighted(Object.keys(sizes).map(Number), (k) => sizes[k]);
  for (let i = 0; i < n; i++) {
    const it = weighted(items.filter((x) => x.stock > 1), (x) => x.pop);
    if (!it || lines.has(it.id)) continue;
    let q;
    if (it.qty) {
      const [lo, hi, step] = it.qty;
      q = Math.round(int(Math.round(lo / step), Math.round(hi / step)) * step * 100) / 100;
    } else {
      q = it.decimal ? int(2, 12) * 0.25 : weighted([1, 2, 3, 4], (k) => ({ 1: 70, 2: 20, 3: 7, 4: 3 })[k]);
    }
    q = Math.min(q, Math.floor(it.stock * 4) / 4 - 0.25);
    if (!it.decimal) q = Math.floor(q);
    if (q <= 0) continue;
    lines.set(it.id, { it, q });
  }
  return [...lines.values()];
}

async function sell(tok, session, { customer = null, discount = false, account = false } = {}) {
  const lines = basket();
  if (!lines.length) return null;
  // credit sales need customers.credit, which only the owner holds by default: the owner rings those up
  const wantAccount = !!customer?.credit && (account || chance(customer.business ? PROFILE.accountShare : 0.5));
  if (wantAccount) { tok = t.owner; session = null; }
  // about a quarter of sales are in ZiG (never on account: accounts are in USD)
  const inZig = !wantAccount && chance(0.25);
  const sale = await post(tok, '/sales', {
    location_id: loc, customer_id: customer?.id ?? null,
    ...(inZig ? { currency_code: 'ZWG', exchange_rate: (zigRate / 100).toFixed(2) } : {}),
    items: lines.map(({ it, q }, i) => {
      const price = inZig ? zig(it.price) : money(it.price);
      return { variant_id: it.id, quantity: String(q), unit_price: price, discount_amount: discount && i === 0 ? money(Number(price) * q * 0.1) : null };
    }),
  });
  const total = Number(sale.total_amount);
  let payments;
  let register = null;
  const onAccount = wantAccount && customer.owed + total <= customer.credit;
  if (onAccount) {
    payments = [];
    customer.owed += total;
  } else {
    const method = session ? weighted(['cash', 'mobile_money', 'card'], (m) => PROFILE.payments[m]) : weighted(['mobile_money', 'card'], (m) => ({ mobile_money: 70, card: 30 })[m]);
    if (method === 'cash') {
      register = session.register_id;
      const step = inZig ? (total < 100 ? 10 : 50) : total < 5 ? 1 : total < 20 ? 5 : 10;
      // exact cash: totals are whole cents (the server rounds each line), rounding up guards float error
      const tendered = chance(0.35) ? (Math.ceil(total * 100 - 1e-6) / 100).toFixed(2) : String(Math.ceil(total / step) * step);
      payments = [{ payment_method: 'cash', amount: sale.total_amount, tendered_amount: tendered }];
    } else {
      payments = [{ payment_method: method, amount: sale.total_amount, tendered_amount: sale.total_amount, reference: method === 'mobile_money' ? ecocashRef() : `POS ${int(100000, 999999)}` }];
    }
  }
  const done = await post(tok, `/sales/${sale.id}/checkout`, { expected_version: sale.version, idempotency_key: key(), register_id: register, payments });
  for (const { it, q } of lines) it.stock -= q;
  stats.sales++;
  return { sale: done, lines, cash: register !== null, onAccount, total };
}

async function restock(day, receive) {
  // receive what is due
  for (const p of pendingPOs.filter((x) => x.receiveOn <= day && !x.done)) {
    const po = await get(t.manager, `/purchases/${p.po.id}`);
    const partial = !p.partialDone && chance(0.15);
    const lines = po.items.map((i) => ({ i, q: partial ? Math.ceil(Number(i.outstanding_quantity) / 2) : Number(i.outstanding_quantity) })).filter((x) => x.q > 0);
    await post(t.manager, `/purchases/${po.id}/receipts`, {
      location_id: loc, idempotency_key: key(), notes: partial ? 'Short delivery: rest to follow' : null,
      items: lines.map(({ i, q }) => ({ purchase_order_item_id: i.id, quantity_received: String(q), unit_cost: i.unit_cost })),
    });
    for (const { i, q } of lines) items.find((x) => x.id === i.variant_id).stock += q;
    if (partial) { p.partialDone = true; p.receiveOn = day + 1; continue; }
    p.done = true;
    // supplier invoice for the order (VAT on standard-rated lines)
    const sup = p.sup;
    const invLines = po.items.map((i) => {
      const it = items.find((x) => x.id === i.variant_id);
      const net = Number(i.ordered_quantity) * Number(i.unit_cost);
      return { description: `${i.product_name} ${i.variant_name}`, quantity: i.ordered_quantity, unit_cost: i.unit_cost, tax_amount: it.code === 'A' ? money(net * 0.155) : '0.00', discount_amount: '0.00', purchase_order_item_id: i.id };
    });
    const due = day + suppliers[sup].payment_terms_days;
    await post(t.manager, `/suppliers/${suppliers[sup].id}/invoices`, {
      idempotency_key: key(), invoice_number: `INV-${suppliers[sup].id}-${int(10000, 99999)}`, supplier_reference: po.po_number ?? null, purchase_order_id: po.id,
      invoice_date: isoDate(0), due_date: isoDate(suppliers[sup].payment_terms_days), currency_code: 'USD', additional_charges: '0.00', notes: null, lines: invLines,
    });
    const amount = invLines.reduce((a, l) => a + Number(l.quantity) * Number(l.unit_cost) + Number(l.tax_amount), 0);
    unpaidInvoices.push({ sup, amount, due });
  }
  if (!receive) return;
  // order from suppliers whose delivery day it is
  for (const [k, sp] of Object.entries(suppliers)) {
    if ((day + k.length) % sp.every !== 0) continue;
    if (pendingPOs.some((p) => p.sup === k && !p.done)) continue;
    const low = items.filter((x) => x.sup === k && x.stock < x.target * 0.6);
    if (!low.length) continue;
    const po = await post(t.manager, '/purchases', {
      supplier_id: sp.id, notes: null, expected_delivery_date: isoDate(1),
      items: low.map((x) => ({ variant_id: x.id, ordered_quantity: String(Math.ceil(x.target * 1.2 - x.stock)), unit_cost: money(x.cost) })),
    });
    await post(t.manager, `/purchases/${po.id}/submit`);
    pendingPOs.push({ po, sup: k, receiveOn: day + 1 });
    stats.pos++;
  }
}

async function payDues(day, session) {
  // suppliers paid on the due date by bank transfer
  for (const inv of unpaidInvoices.filter((x) => x.due <= day && !x.paid)) {
    await post(t.manager, `/suppliers/${suppliers[inv.sup].id}/payments`, { idempotency_key: key(), amount: money(inv.amount), payment_method: 'other', reference: `EFT ${int(1000000, 9999999)}`, notes: 'Bank transfer' });
    inv.paid = true;
    stats.payments++;
  }
  // account customers settle part of their balance now and then
  for (const c of customers.filter((x) => x.owed > 5)) {
    if (!chance(c.business ? 0.12 : 0.2)) continue;
    const amount = c.business ? c.owed : Math.min(c.owed, int(2, 6) * 5);
    const cash = session && !c.business && chance(0.5);
    await post(t.chipo, `/customers/${c.id}/payments`, {
      idempotency_key: key(), amount: money(amount), payment_method: cash ? 'cash' : c.business ? 'other' : 'mobile_money',
      cash_session_id: cash ? session.id : null, reference: cash ? null : c.business ? `EFT ${int(1000000, 9999999)}` : ecocashRef(),
    });
    c.owed -= amount;
    stats.payments++;
  }
}

async function tradingDay(day, { live = false } = {}) {
  const date = new Date(`${isoDate(day - DAYS)}T12:00:00`);
  const dow = date.getDay(); // 0 Sun
  const dom = date.getDate();
  if (dow === 0 && !live && chance(0.5)) return; // some Sundays closed
  const busy = dow === 5 || dow === 6 || dom >= 25 || dom <= 2; // weekends and month-end payday
  const spd = PROFILE.salesPerDay;
  const nSales = live ? int(...spd.live) : Math.round((busy ? int(...spd.busy) : int(...spd.quiet)) * (dow === 0 ? 0.5 : 1));
  const t0 = DB && !live ? clock() : null;

  if (day > 0) {
    zigRate = Math.max(2400, Math.min(2900, zigRate + int(-6, 8)));
    await post(t.manager, '/currencies/ZWG/rates', { rate: (zigRate / 100).toFixed(2), notes: 'RBZ interbank (demo)' });
  }
  await restock(day, true);
  const s1 = await post(t.chipo, `/cash-registers/${registers[0].id}/sessions`, { opening_float: '50.00', opening_notes: null, currency_floats: [{ currency_code: 'ZWG', amount: '500.00' }] });
  const s2 = busy || live ? await post(t.tinashe, `/cash-registers/${registers[1].id}/sessions`, { opening_float: '30.00', opening_notes: null, currency_floats: [{ currency_code: 'ZWG', amount: '300.00' }] }) : null;

  const sold = [];
  for (let i = 0; i < nSales; i++) {
    const second = s2 && chance(0.45);
    const tok = second ? t.tinashe : t.chipo;
    const session = second ? s2 : s1;
    const customer = chance(0.22) ? weighted(customers, (c) => (c.business ? 1.5 : 1)) : null;
    const r = await sell(tok, session, { customer });
    if (r) sold.push({ ...r, session });
  }
  // the manager rings up the odd sale with a discount (card/mobile only)
  if (chance(0.4)) { const r = await sell(t.manager, null, { discount: true }); if (r) sold.push({ ...r, session: null }); }

  // an occasional return with a cash refund, and a void
  const returnable = sold.filter((x) => !x.onAccount && x.cash);
  if (returnable.length && chance(live ? 1 : 0.18)) {
    const x = pick(returnable);
    const item = x.sale.items[0];
    const line = x.lines.find((l) => l.it.id === item.variant_id);
    const condition = pick(['resellable', 'resellable', 'damaged']);
    const ret = await post(t.manager, `/sales/${x.sale.id}/returns`, {
      reason: pick(['Expired product', 'Damaged packaging', 'Customer bought the wrong size', 'Leaking bottle']), idempotency_key: key(),
      items: [{ sale_item_id: item.id, quantity: line.it.decimal ? item.quantity : '1', item_condition: condition }],
    });
    if (condition === 'resellable') line.it.stock += line.it.decimal ? Number(item.quantity) : 1;
    const due = ret.items.reduce((a, i) => a + Number(i.refundable_amount), 0);
    await post(t.manager, `/sales/returns/${ret.id}/refunds`, { idempotency_key: key(), payment_method: 'cash', amount: money(due), register_id: x.session.register_id });
    stats.returns++;
    returnable.splice(returnable.indexOf(x), 1);
  }
  if (returnable.length && chance(live ? 1 : 0.1)) {
    const x = pick(returnable);
    await post(t.manager, `/sales/${x.sale.id}/void`, {
      idempotency_key: key(), reason: 'Rung up twice by mistake', register_id: x.session.register_id,
      refunds: x.sale.payments.map((p) => ({ payment_method: p.payment_method, amount: p.amount })),
    });
    for (const { it, q } of x.lines) it.stock += q;
    stats.voids++;
  }

  // expenses
  if (chance(0.5)) { await post(t.manager, '/expenses', { idempotency_key: key(), category: 'Transport', description: pick(PROFILE.transport), amount: money(int(3, 12)), payment_method: 'cash', cash_session_id: s1.id }); stats.expenses++; }
  if (dow === 1) { await post(t.manager, '/expenses', { idempotency_key: key(), category: 'Utilities', description: 'ZESA prepaid electricity tokens', amount: money(int(25, 45)), payment_method: 'mobile_money', reference: ecocashRef() }); stats.expenses++; }
  if (dow === 3 && chance(0.6)) { await post(t.manager, '/expenses', { idempotency_key: key(), category: 'Cleaning', description: 'Cleaning materials', amount: money(int(4, 10)), payment_method: 'cash', cash_session_id: s1.id }); stats.expenses++; }
  if (dom === 1 || (day === 0 && !live)) { await post(t.owner, '/expenses', { idempotency_key: key(), category: 'Rent', description: 'Shop rent', amount: PROFILE.rent, payment_method: 'bank_transfer', reference: `EFT ${int(1000000, 9999999)}` }); stats.expenses++; }
  if (dom === 25) { await post(t.owner, '/expenses', { idempotency_key: key(), category: 'Wages', description: 'Staff wages', amount: PROFILE.wages, payment_method: 'bank_transfer', reference: `EFT ${int(1000000, 9999999)}` }); stats.expenses++; }
  if (dom === 15) { await post(t.owner, '/expenses', { idempotency_key: key(), category: 'Licences & levies', description: 'City council refuse and shop licence', amount: '35.00', payment_method: 'bank_transfer' }); stats.expenses++; }

  await payDues(day, s1);
  await restock(day, false);

  if (live) return { s1, s2 };

  // a cash drop on busy days, then count and close the tills
  for (const [s, tok] of [[s1, t.chipo], [s2, t.tinashe]]) {
    if (!s) continue;
    let sum = await get(tok, `/cash-sessions/${s.id}/summary`);
    if (Number(sum.calculated_expected_cash) > 250) {
      await post(tok, `/cash-sessions/${s.id}/movements`, { movement_type: 'cash_drop', amount: '200.00', reference: 'Safe', idempotency_key: key() });
      sum = await get(tok, `/cash-sessions/${s.id}/summary`);
    }
    const variance = chance(0.15) ? pick([-2, -1, -0.5, 0.5, 1]) : 0;
    await post(tok, `/cash-sessions/${s.id}/close`, {
      closing_cash_count: money(Number(sum.calculated_expected_cash) + variance), closing_notes: variance ? 'Count differs: checked twice' : null,
      currency_counts: (sum.currencies ?? []).map((c) => ({ currency_code: c.currency_code, amount: money(Number(c.calculated_expected_cash) + (chance(0.1) ? pick([-10, -5, 5]) : 0)) })),
    });
  }
  if (t0) moveBatch(company, t0, isoDate(day - DAYS));
}

for (let day = 0; day < DAYS; day++) {
  await tradingDay(day);
  if ((day + 1) % 5 === 0 || day === DAYS - 1) log(`  traded day ${day + 1}/${DAYS}: ${stats.sales} sales so far`);
}

/* ---------------------------------------------------------------- today */
log('  today: fiscalisation (simulation) on, tills open');
await post(t.owner, '/fiscal/devices/simulation');
const today = await tradingDay(DAYS, { live: true });
// a sale for a VAT-registered business customer on account (its fiscal invoice carries the buyer's TIN)
const creche = customers.find((c) => c.business);
await sell(t.chipo, today.s1, { customer: creche, account: true });
// a parked sale waiting to be finished
const parked = items.find((x) => x.stock > 5 && !x.made) ?? items[0];
await post(t.chipo, '/sales', { location_id: loc, customer_id: customers[0].id, notes: 'Customer went to fetch cash', items: [{ variant_id: parked.id, quantity: '2', unit_price: money(parked.price) }] });
// a storeroom: stock goes in there, one transfer to the shop floor has been received (one item short)
// and another is on its way
const storeroom = await post(t.owner, '/locations', { name: 'Storeroom', code: 'STORE', location_type: 'warehouse' });
const shelf = items.filter((x) => !x.decimal && !x.made).slice(0, 4);
for (const x of shelf) {
  await post(t.manager, '/inventory/adjustments', { location_id: storeroom.id, variant_id: x.id, movement_type: 'adjustment_in', quantity_delta: '24', idempotency_key: key(), notes: 'Bulk delivery into the storeroom' });
}
const tr1 = await post(t.manager, '/inventory/transfers', { from_location_id: storeroom.id, to_location_id: loc, notes: 'Morning restock', idempotency_key: key(), items: shelf.map((x) => ({ variant_id: x.id, quantity: '6' })) });
await post(t.manager, `/inventory/transfers/${tr1.id}/receive`, { expected_version: tr1.version, notes: 'One carton damaged', items: [{ item_id: tr1.items.find((i) => i.variant_id === shelf[0].id).id, quantity_received: '5' }] });
for (const x of shelf) x.stock += 6;
shelf[0].stock -= 1;
await post(t.manager, '/inventory/transfers', { from_location_id: storeroom.id, to_location_id: loc, notes: 'Afternoon restock', idempotency_key: key(), items: shelf.slice(0, 2).map((x) => ({ variant_id: x.id, quantity: '4' })) });
// a draft purchase order and one on order
// (to the supplier whose goods are lowest against their usual level)
const draftSup = Object.keys(suppliers).sort((a, b) => {
  const low = (k) => Math.min(...items.filter((x) => x.sup === k && !x.made).map((x) => x.stock / x.target), 1);
  return low(a) - low(b);
})[0];
const lowNow = items.filter((x) => x.sup === draftSup && !x.made).slice(0, 3);
await post(t.manager, '/purchases', { supplier_id: suppliers[draftSup].id, notes: 'Check prices before sending', items: lowNow.map((x) => ({ variant_id: x.id, ordered_quantity: '12', unit_cost: money(x.cost) })) });
await fetch(`${API}/api/v1/fiscal/sync`, { method: 'POST', headers: { authorization: `Bearer ${t.owner}` } });

/* ---------------------------------------------------------------- report */
const secs = ((Date.now() - started) / 1000).toFixed(0);
log(`
Done in ${secs}s (${calls} API calls).
  ${stats.sales} sales, ${stats.returns} returns, ${stats.voids} voids, ${stats.pos} purchase orders,
  ${stats.expenses} expenses, ${stats.payments} account payments.

Sign in to the desktop app with:
  Server       ${API.replace(/^https?:\/\//, '')}
  Company ID   ${company}
  Password     ${PASSWORD}   (same for every user)
  Shop         ${SHOP} (${KIND})
  Users        owner (${PROFILE.ownerName.split(' ')[0]}, owner) · manager (${PROFILE.staff[0][0].split(' ')[0]}, manager) · chipo, tinashe (cashiers)

Today: both tills are open, fiscalisation runs in SIMULATION mode, one sale is parked,
one purchase order is a draft, and a storeroom transfer is on its way to the shop floor. Re-run this script any time for another, separate demo shop.`);
