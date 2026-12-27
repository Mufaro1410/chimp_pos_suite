/** Decimal amounts and quantities travel as strings ("12.5000"). Never parse them as floats. */
export type Dec = string;

export interface Company {
  id: string;
  name: string;
  business_type: string | null;
  description: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country_code: string;
  timezone: string;
  locale: string;
  default_currency: string;
  status: string;
  version: number;
  updated_at: string;
}

/** Basic company info every signed-in user may read (no settings permission needed). */
export interface CompanyBasics {
  id: string;
  name: string;
  default_currency: string;
  locale: string;
  timezone: string;
  vat_registered?: boolean;
  prices_include_tax?: boolean;
  tin?: string | null;
  vat_number?: string | null;
  /** 0 = the shop has no logo of its own; changes whenever the logo does. */
  logo_version?: number;
  /** Cashiers may add customers at the till. */
  till_can_add_customers?: boolean;
  /** lay-by rules for new lay-bys: minimum deposit (% of the total) and days to pay (0 = no limit) */
  layby_min_deposit_percent?: Dec;
  layby_term_days?: number;
  /** For the letterhead on quotes and invoices. */
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  email?: string | null;
}

/** The shop's own logo (GET /shop/logo). */
export interface ShopLogo {
  data_url: string | null;
  version: number;
}

export interface MeUser {
  user_id: string;
  company_id: string;
  company: CompanyBasics;
  name: string;
  username: string;
  email: string | null;
  status: string;
  must_change_password: boolean;
  last_login_at: string | null;
  roles: string[];
  permissions: string[];
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  refresh_expires_in: number;
  must_change_password: boolean;
}

export interface LoginResponse extends TokenResponse {
  user: { id: string; company_id: string; name: string; username: string };
}

export interface Unit {
  id: number;
  code: string;
  name: string;
  symbol: string;
  allows_decimal: boolean;
  is_active: boolean;
}

export interface Category {
  id: number;
  parent_id: number | null;
  name: string;
  description: string | null;
  is_active: boolean;
  version: number;
}

export interface Location {
  id: number;
  name: string;
  code: string;
  location_type: 'store' | 'warehouse' | string;
  address: string | null;
  is_default: boolean;
  is_active: boolean;
  version: number;
}

export interface Variant {
  id: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit_id: number;
  unit_code: string;
  unit_name: string;
  unit_symbol: string;
  selling_price: Dec;
  cost_price: Dec | null;
  /** at or below this (all locations together) the product is low on stock */
  reorder_level?: Dec | null;
  /** Tax category; null = the shop's default category. */
  tax_rate_id?: number | null;
  is_default: boolean;
  is_active: boolean;
  version: number;
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  category_id: number | null;
  track_inventory: boolean;
  is_active: boolean;
  version: number;
  variants: Variant[];
}

export interface VariantInput {
  name: string;
  sku?: string | null;
  barcode?: string | null;
  unit_id: number;
  selling_price: Dec;
  cost_price?: Dec | null;
  tax_rate_id?: number | null;
  /** low-stock level (all locations together); null clears it, left out keeps it */
  reorder_level?: Dec | null;
}

export interface ProductInput {
  name: string;
  description?: string | null;
  category_id?: number | null;
  track_inventory?: boolean;
}

export type TransferStatus = 'in_transit' | 'received' | 'cancelled';

export interface StockTransferItem {
  id: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  unit_code: string;
  quantity_sent: Dec;
  /** null until the transfer is received */
  quantity_received: Dec | null;
}

export interface StockTransferSummary {
  id: number;
  transfer_number: number;
  from_location_id: number;
  from_location_name: string;
  to_location_id: number;
  to_location_name: string;
  status: TransferStatus;
  notes: string | null;
  sent_by_name: string | null;
  sent_at: string;
  received_by_name: string | null;
  received_at: string | null;
  receive_notes: string | null;
  cancelled_by_name: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  version: number;
  item_count: number;
  quantity_sent: Dec;
  /** sent but not received, once received */
  quantity_short: Dec;
}

export interface StockTransfer extends StockTransferSummary {
  items: StockTransferItem[];
}

export interface StockCountItem {
  id: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  unit_code: string;
  counted_quantity: Dec;
  /** what the system held when the product was counted */
  system_quantity: Dec;
  /** counted − system */
  variance: Dec;
  /** stock right after posting */
  quantity_after: Dec;
  unit_cost: Dec | null;
  counted_at: string | null;
}

export interface StockCountSummary {
  id: number;
  count_number: number;
  location_id: number;
  location_name: string;
  notes: string | null;
  counted_by_name: string | null;
  posted_at: string;
  item_count: number;
  items_with_variance: number;
  net_variance: Dec;
  /** the variance at cost price, in the shop's own currency */
  variance_value: Dec;
}

export interface StockCount extends StockCountSummary {
  items: StockCountItem[];
}

export interface StockCountLineInput {
  variant_id: number;
  counted_quantity: Dec;
  /** the stock shown when the product was counted: sales made during the count are kept */
  system_quantity?: Dec | null;
  counted_at?: string | null;
}

export interface StockRow {
  location_id: number;
  location_name: string;
  variant_id: number;
  product_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  unit_code: string;
  unit_name: string;
  quantity_on_hand: Dec;
  reserved_quantity: Dec;
  available_quantity: Dec;
  version: number;
}

export type AdjustmentType = 'adjustment_in' | 'adjustment_out' | 'count_adjustment';

export interface StockMovement {
  id: number;
  location_id: number;
  variant_id: number;
  movement_type: string;
  quantity_delta: Dec;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  location_name: string | null;
  product_name: string | null;
  variant_name: string | null;
  sku: string | null;
  created_by_name: string | null;
}

export interface Customer {
  id: number;
  customer_number: number;
  currency_code: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  tax_number: string | null;
  notes: string | null;
  credit_enabled: boolean;
  credit_limit: Dec;
  payment_terms_days: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface Supplier {
  id: number;
  supplier_number: number;
  name: string;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  tax_number: string | null;
  notes: string | null;
  payment_terms_days: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface AccountBalance {
  party_id: number;
  currency_code: string;
  balance: Dec;
  /** Customers only: money received on account that is not applied to any sale yet. */
  unapplied_amount?: Dec;
  /** Customers only: credit notes given on the account rather than against a sale. */
  credit_not_on_sales?: Dec;
}

/** Result of applying money already received from a customer to their unpaid sales. */
export interface ApplyPaymentsResult {
  applied_amount: Dec;
  unapplied_amount: Dec;
  allocations: { payment_id: number; payment_number: number; sale_id: number; amount: Dec }[];
}

export interface StatementLine {
  event_type: string;
  document_id: number;
  event_at: string;
  reference: string | null;
  balance_delta: Dec;
  balance_after: Dec;
}

export interface OutstandingSale {
  id: number;
  document_number: string;
  document_date: string;
  total_amount: Dec;
  allocated_amount: Dec;
  credited_amount: Dec;
  outstanding_amount: Dec;
  /** When it must be paid (customer sales: sale date + the customer's payment terms, 30 days if not set). */
  due_date?: string | null;
}

export interface PurchaseItem {
  id: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  unit_code: string;
  unit_name: string;
  ordered_quantity: Dec;
  received_quantity: Dec;
  outstanding_quantity: Dec;
  unit_cost: Dec;
  line_total: Dec;
}

export interface PurchaseOrder {
  id: number;
  order_number: number;
  supplier_id: number;
  supplier_name: string;
  status: string;
  order_date: string;
  expected_delivery_date: string | null;
  subtotal: Dec;
  tax_total: Dec;
  discount_total: Dec;
  total_amount: Dec;
  notes: string | null;
  created_at: string;
  version: number;
  items: PurchaseItem[];
}

export interface SaleItem {
  id: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  barcode: string | null;
  unit_code: string;
  unit_name: string;
  quantity: Dec;
  unit_price: Dec;
  discount_amount: Dec;
  tax_rate: Dec;
  tax_amount: Dec;
  /** e.g. "A"; null when no VAT applies. */
  tax_code?: string | null;
  tax_exempt?: boolean;
  tax_inclusive?: boolean;
  line_subtotal: Dec;
  line_total: Dec;
}

export interface SalePayment {
  id: number;
  payment_method: string;
  currency_code: string;
  amount: Dec;
  tendered_amount: Dec;
  change_given: Dec;
  reference: string | null;
  notes: string | null;
  received_by: string;
  created_at: string;
}

export interface Sale {
  id: number;
  sale_number: number;
  location_id: number;
  customer_id: number | null;
  status: string;
  /** The sale's currency; amounts on the sale, its lines and payments are in it. */
  currency_code: string;
  /** Units of currency_code per 1 unit of the shop's own currency ("1" for the shop's currency). */
  exchange_rate?: Dec;
  subtotal: Dec;
  discount_total: Dec;
  tax_total: Dec;
  total_amount: Dec;
  /** VAT is inside total_amount (not added to it). */
  tax_inclusive?: boolean;
  notes: string | null;
  created_by: string;
  completed_by: string | null;
  completed_at: string | null;
  created_at: string;
  version: number;
  items: SaleItem[];
  payments: SalePayment[];
}

export interface Expense {
  id: number;
  expense_number: number;
  category: string;
  description: string;
  amount: Dec;
  currency_code: string;
  expense_date: string;
  payment_method: string;
  reference: string | null;
  notes: string | null;
  supplier_id: number | null;
  cash_session_id: number | null;
  status: string;
  voided_at: string | null;
  void_reason: string | null;
  created_by: string;
  created_at: string;
  version: number;
}

export interface CashRegister {
  id: number;
  location_id: number;
  code: string;
  name: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Role {
  id: string;
  name: string;
  description: string | null;
  role_key: string;
  is_system_role: boolean;
  is_active: boolean;
  version: number;
  permissions: Permission[];
}

export interface Permission {
  id: string;
  permission_key: string;
  resource: string;
  action: string;
  description: string | null;
}

export interface UserRow {
  id: string;
  company_id: string;
  name: string;
  email: string | null;
  username: string;
  status: string;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  roles: { id: string; name: string; role_key: string; is_system_role: boolean }[];
  /** Works at every branch, or only at `location_ids` (and then sees only those branches). */
  all_locations: boolean;
  location_ids: number[];
}

export interface DashboardReport {
  /** The branches the figures cover; null = the whole business. */
  location_ids?: number[] | null;
  active_products: number;
  total_products: number;
  average_transaction_value: Dec;
  cash_registers: {
    code: string;
    is_active: boolean;
    name: string;
    opened_at: string | null;
    register_id: number;
    session_id: number | null;
    session_status: string | null;
  }[];
  currency_code: string;
  date: string;
  low_stock_product_count: number | null;
  low_stock_threshold: Dec | null;
  out_of_stock_product_count: number;
  recent_sales: { completed_at: string; id: number; sale_number: number; status: string; total_amount: Dec; currency_code?: string }[];
  /** today's sales in each currency, in that currency */
  sales_by_currency?: { currency_code: string; amount: Dec; transaction_count: number }[];
  recent_stock_movements: {
    created_at: string;
    id: number;
    location_id: number;
    movement_type: string;
    quantity_delta: Dec;
    variant_id: number;
  }[];
  sales_by_payment_method: { amount: Dec; payment_method: string }[];
  sales_total: Dec;
  sales_transaction_count: number;
}

export interface PushDevice {
  id: number;
  platform: 'ios' | 'android';
  device_name: string | null;
  created_at: string;
  /** false when the server is set not to send notifications */
  push_enabled: boolean;
  check_every_seconds: number;
}

export interface PushSendReport { sent: number; failed: number; removed: number; errors: string[] }

export interface PushCheckReport {
  new_alerts: { key: string; kind: string; text: string }[];
  first_check: boolean;
  notification: { title: string; body: string } | null;
  delivery: PushSendReport;
}

export interface AlertsReport {
  generated_at: string;
  /** The branches covered; null = the whole business. Overdue orders show only for the whole business. */
  location_ids?: number[] | null;
  currency_code: string;
  low_stock: { count: number; items: { variant_id: number; product_name: string; variant_name: string; sku: string | null; unit_code: string; quantity_on_hand: Dec; reorder_level: Dec }[] };
  out_of_stock: { count: number; items: { variant_id: number; product_name: string; variant_name: string; sku: string | null; unit_code: string; quantity_on_hand: Dec; last_sold_at: string }[] };
  till_variances: { session_id: number; register_name: string; closed_at: string; closed_by_name: string | null; currency_code: string; variance: Dec }[];
  tills_open_long: { session_id: number; register_name: string; opened_at: string; opened_by_name: string | null }[];
  overdue_orders: { id: number; order_number: number; supplier_name: string; expected_delivery_date: string }[];
  slow_transfers: { id: number; transfer_number: number; from_location_name: string; to_location_name: string; sent_at: string }[];
  count_losses: { id: number; count_number: number; location_name: string; posted_at: string; variance_value: Dec }[];
  voids_today: { count: number; amount: Dec; items: { id: number; sale_number: number; amount: Dec; reason: string; created_at: string; voided_by_name: string | null }[] };
  fiscal: { pending_over_an_hour: number; rejected_last_30_days: number; days_close_failed: number };
  sync_rejected: number;
  /** Deliveries in the last 7 days that cost over 10% more than the average (whole business only). */
  cost_rises?: { variant_id: number; product_name: string; variant_name: string; sku: string | null; old_cost: Dec; delivery_cost: Dec; new_cost: Dec; delivered_at: string }[];
  /** Products whose average cost is above their price (without VAT when the shop charges VAT). */
  selling_below_cost?: { variant_id: number; product_name: string; variant_name: string; sku: string | null; cost_price: Dec; price_ex_vat: Dec }[];
}

export interface SalesSummaryReport {
  average_transaction_value: Dec;
  breakdown: { gross_sales: Dec; period: string; transaction_count: number }[];
  currency_code: string;
  from: string;
  gross_sales: Dec;
  interval: string;
  net_sales: Dec;
  refunds_paid: Dec;
  returns: Dec;
  to: string;
  transaction_count: number;
}

export interface AuditEntry {
  id: number;
  user_id: string | null;
  method: string;
  path: string;
  status_code: number;
  created_at: string;
}

/** A page of a list. The backend does not return totals, so we detect "more" by over-fetching one row. */
export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

/* ======================================================================== selling */

export type PaymentMethod = 'cash' | 'card' | 'mobile_money' | 'other';
/**
 * Money received from customers, paid to suppliers or spent on expenses (not at the till): also
 * bank transfers and back-office cash (cash_office: from or into the office / safe, no till shift).
 * "cash" is always till cash and needs an open shift.
 */
export type AccountMethod = PaymentMethod | 'bank_transfer' | 'cash_office';

export interface SaleLineInput {
  variant_id: number;
  quantity: Dec;
  unit_price: Dec;
  discount_amount?: Dec | null;
  tax_rate?: Dec | null;
}

export interface SalePaymentInput {
  payment_method: PaymentMethod;
  amount: Dec;
  tendered_amount: Dec;
  reference?: string | null;
  notes?: string | null;
}

export interface CheckoutOutcome {
  sale: Sale;
  replayed: boolean;
}

export type ItemCondition = 'resellable' | 'damaged' | 'unsellable';

export interface SaleReturnItem {
  id: number;
  sale_item_id: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  quantity: Dec;
  item_condition: ItemCondition | string;
  refundable_amount: Dec;
}

export interface SaleReturn {
  id: number;
  sale_id: number;
  location_id: number;
  reason: string;
  notes: string | null;
  created_by: string;
  created_at: string;
  items: SaleReturnItem[];
}

export interface SaleRefund {
  id: number;
  sale_id: number;
  return_id: number | null;
  void_id: number | null;
  cash_session_id: number | null;
  payment_method: string;
  amount: Dec;
  reference: string | null;
  notes: string | null;
  refunded_by: string;
  created_at: string;
}

export interface SaleVoid {
  id: number;
  sale_id: number;
  reason: string;
  notes: string | null;
  created_by: string;
  created_at: string;
}

/* ============================================================================ cash */

export type CashMovementType = 'cash_in' | 'cash_out' | 'paid_out' | 'cash_drop';

export interface CashSession {
  id: number;
  register_id: number;
  location_id: number;
  status: 'open' | 'closed' | string;
  opening_float: Dec;
  opening_notes: string | null;
  opened_by: string;
  opened_at: string;
  closed_by: string | null;
  closed_at: string | null;
  expected_cash: Dec | null;
  closing_cash_count: Dec | null;
  cash_variance: Dec | null;
  closing_notes: string | null;
  version: number;
  /** cash in other currencies (the fields above are the shop's own currency) */
  currencies?: SessionCurrency[];
}

export interface SessionCurrency {
  currency_code: string;
  opening_float: Dec;
  expected_cash: Dec | null;
  closing_cash_count: Dec | null;
  cash_variance: Dec | null;
}

export interface CurrencyAmount {
  currency_code: string;
  amount: Dec;
}

/** Cash in one currency during a till session. */
export interface CurrencyCash {
  currency_code: string;
  opening_float: Dec;
  total_cash_sales: Dec;
  total_cash_refunds: Dec;
  total_cash_in: Dec;
  total_cash_out: Dec;
  total_paid_out: Dec;
  total_cash_drops: Dec;
  total_layby_payments?: Dec;
  total_layby_refunds?: Dec;
  calculated_expected_cash: Dec;
}

export interface CashMovement {
  id: number;
  register_session_id: number;
  movement_type: CashMovementType | string;
  currency_code?: string;
  amount: Dec;
  reference: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
}

export interface CashSessionSummary {
  session: CashSession;
  total_cash_sales: Dec;
  total_cash_refunds: Dec;
  total_customer_receipts: Dec;
  total_supplier_payments: Dec;
  total_customer_payment_reversals: Dec;
  total_supplier_payment_reversals: Dec;
  total_cash_in: Dec;
  total_cash_out: Dec;
  total_paid_out: Dec;
  total_cash_drops: Dec;
  /** lay-by payments taken in cash, and lay-by refunds paid out in cash */
  total_layby_payments?: Dec;
  total_layby_refunds?: Dec;
  calculated_expected_cash: Dec;
  /** the same for each other currency the till holds */
  currencies?: CurrencyCash[];
}

/* ===================================================================== currencies */

export interface AcceptedCurrency {
  currency_code: string;
  is_base: boolean;
  is_active: boolean;
  /** units per 1 unit of the base currency; null until a rate is set */
  rate: Dec | null;
  rate_effective_at: string | null;
}

export interface CurrencySettings {
  base_currency: string;
  currencies: AcceptedCurrency[];
}

export interface ExchangeRate {
  id: number;
  currency_code: string;
  rate: Dec;
  effective_at: string;
  notes: string | null;
  created_by_name: string | null;
}

/* ================================================================ trading parties */

export interface CustomerInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  tax_number?: string | null;
  notes?: string | null;
}

export interface SupplierInput extends CustomerInput {
  contact_person?: string | null;
  payment_terms_days: number;
}

export interface Allocation {
  document_id: number;
  amount: Dec;
}

export interface PartyPaymentInput {
  idempotency_key?: string;
  amount: Dec;
  payment_method: AccountMethod;
  cash_session_id?: number | null;
  reference?: string | null;
  notes?: string | null;
  allocations?: Allocation[];
}

export interface PostingResult {
  id: number;
  document_number: number | null;
  replayed: boolean;
}

export interface PaymentDetail {
  id: number;
  amount: Dec;
  payment_method: string;
  cash_session_id: number | null;
  reference: string | null;
  notes: string | null;
  created_at: string;
  reversed_amount: Dec;
  allocations: { allocation_id: number; document_id: number; amount: Dec; reversed_amount: Dec }[];
  [key: string]: unknown;
}

export interface SupplierInvoiceLine {
  id: number;
  description: string;
  quantity: Dec;
  unit_cost: Dec;
  tax_amount: Dec;
  discount_amount: Dec;
  line_total: Dec;
  purchase_order_item_id: number | null;
  goods_receipt_item_id: number | null;
}

export interface SupplierInvoice {
  id: number;
  supplier_id: number;
  invoice_number: string;
  supplier_reference: string | null;
  purchase_order_id: number | null;
  invoice_date: string;
  due_date: string | null;
  currency_code: string;
  subtotal: Dec;
  tax_total: Dec;
  discount_total: Dec;
  additional_charges: Dec;
  total_amount: Dec;
  status: string;
  posted_at: string | null;
  lines: SupplierInvoiceLine[];
}

export interface SupplierInvoiceInput {
  idempotency_key?: string;
  invoice_number: string;
  supplier_reference?: string | null;
  purchase_order_id?: number | null;
  invoice_date: string;
  due_date?: string | null;
  currency_code: string;
  additional_charges: Dec;
  notes?: string | null;
  lines: { description: string; quantity: Dec; unit_cost: Dec; tax_amount: Dec; discount_amount: Dec; purchase_order_item_id?: number | null }[];
}

/* ======================================================================= purchasing */

export interface PurchaseOrderInput {
  supplier_id: number;
  order_date?: string | null;
  expected_delivery_date?: string | null;
  tax_total?: Dec | null;
  discount_total?: Dec | null;
  notes?: string | null;
  items: { variant_id: number; ordered_quantity: Dec; unit_cost: Dec }[];
}

export interface GoodsReceipt {
  id: number;
  receipt_number: number;
  purchase_order_id: number;
  location_id: number;
  received_by: string;
  notes: string | null;
  received_at: string;
  items: { id: number; purchase_order_item_id: number; quantity_received: Dec; unit_cost: Dec }[];
}

/* ========================================================================= expenses */

export type ExpenseMethod = AccountMethod;

export interface ExpenseInput {
  idempotency_key?: string;
  category: string;
  description: string;
  amount: Dec;
  expense_date?: string | null;
  payment_method: ExpenseMethod;
  cash_session_id?: number | null;
  supplier_id?: number | null;
  reference?: string | null;
  notes?: string | null;
}

export interface ExpenseSummary {
  from: string;
  to: string;
  currency_code: string;
  total: Dec;
  count: number;
  by_category: { category: string; total: Dec; count: number }[];
}

/* ==================================================================== administration */

export interface ShopInput {
  expected_version: number;
  name: string;
  business_type?: string | null;
  description?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country_code: string;
  timezone: string;
  locale: string;
  default_currency: string;
}

/* ============================================================================ sync */

export interface SyncBootstrap {
  server_time: string;
  company: { id: string; name: string; timezone: string; default_currency: string };
  units: { id: number; code: string; name: string; symbol: string | null; allows_decimal: boolean }[];
  permissions: string[];
  entities: string[];
  operation_types: string[];
  max_operations_per_push: number;
}

export interface SyncPullPage<T = Record<string, unknown>> {
  entity: string;
  items: T[];
  next_cursor: string;
  has_more: boolean;
  server_time: string;
}

export type SyncOpType = 'sale.checkout' | 'expense.create' | 'stock.adjust' | 'customer.payment' | 'cash.movement' | 'quote.create';

export interface SyncPushOperation {
  client_op_id: string;
  op_type: SyncOpType;
  client_created_at: string;
  payload: unknown;
}

export interface SyncPushResult {
  client_op_id: string;
  op_type: string;
  /** applied | duplicate | rejected | error | in_progress */
  status: 'applied' | 'duplicate' | 'rejected' | 'error' | 'in_progress';
  result: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
  retryable: boolean;
}

export interface SyncOperation {
  id: number;
  client_op_id: string;
  device_id: string | null;
  user_id: string;
  op_type: string;
  status: string;
  payload: unknown;
  result: unknown;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
  client_created_at: string | null;
  received_at: string;
  processed_at: string | null;
  resolution_note: string | null;
}

/** Report endpoints return loosely structured JSON; each screen picks the fields it shows. */
export type ReportData = Record<string, unknown> & { items?: Record<string, unknown>[] };

export interface ReportQuery {
  from?: string;
  to?: string;
  interval?: 'day' | 'week' | 'month';
  limit?: number;
  offset?: number;
  location_id?: number;
  supplier_id?: number;
  status?: string;
  threshold?: string;
  payment_method?: string;
  variant_id?: number;
}

/* ======================================================================== tax */

export interface TaxSettings {
  vat_registered: boolean;
  tin: string | null;
  vat_number: string | null;
  prices_include_tax: boolean;
  version: number;
}

export interface TaxRate {
  id: number;
  code: string;
  name: string;
  /** null = exempt */
  percent: Dec | null;
  is_default: boolean;
  is_active: boolean;
  version: number;
}

/* ============================================================== fiscalisation */

export interface FiscalDayInfo {
  id: number;
  fiscal_day_no: number;
  status: 'open' | 'closing' | 'closed' | 'close_failed' | string;
  opened_at: string;
  receipt_count: number;
  hours_open: number;
  close_error: string | null;
}

/** One branch's fiscal device. */
/**
 * A sale with a customer: what it still owes, and how much money a refund may pay back. A return on
 * such a sale first comes off what is owed; money goes back only for what was paid beyond that.
 */
export type SaleAccount =
  | { on_account: false }
  | { on_account: true; total_amount: Dec; returned_amount: Dec; paid_amount: Dec; credited_amount: Dec; outstanding_amount: Dec; money_due: Dec };

export interface FiscalDeviceStatus {
  location_id: number;
  simulation: boolean;
  mode: 'simulation' | 'zimra_test' | 'zimra_production' | string;
  device_id: number;
  serial_no: string;
  taxpayer_name: string | null;
  taxpayer_tin: string | null;
  vat_number: string | null;
  branch_name: string | null;
  branch_address: string | null;
  qr_url: string;
  applicable_taxes: { taxID: number; taxPercent?: number; taxName: string }[];
  receipt_global_no: number;
  current_day: FiscalDayInfo | null;
  pending_receipts: number;
  rejected_receipts: number;
  submitted_receipts: number;
  last_error: string | null;
}

/** A branch (inventory location) and its fiscal device, if it has one. */
export interface FiscalBranch {
  location_id: number;
  location_name: string;
  location_code: string;
  is_default: boolean;
  location_active: boolean;
  /** The day closes by itself at this time (shop time, HH:MM) when enabled. */
  auto_close?: { enabled: boolean; time: string };
  device: FiscalDeviceStatus | null;
}

/**
 * Fiscalisation across the shop. Each branch has its own device (`branches`). The first device's
 * fields are also repeated at the top level for clients written before devices were per branch.
 */
export interface FiscalStatus extends Partial<FiscalDeviceStatus> {
  enabled: boolean;
  device_count: number;
  branches: FiscalBranch[];
}

export interface FiscalDaySummary {
  id: number;
  fiscal_day_no: number;
  status: string;
  opened_at: string;
  closed_at: string | null;
  receipt_count: number;
  close_error: string | null;
  closed_automatically?: boolean;
  device_id: number;
  simulation: boolean;
  location_id: number;
  location_name: string;
  sales_total: Dec;
  credit_notes_total: Dec;
}

export interface FiscalCounter {
  fiscalCounterType: string;
  fiscalCounterCurrency: string;
  fiscalCounterTaxID?: number;
  fiscalCounterTaxPercent?: number | string;
  fiscalCounterMoneyType?: string;
  fiscalCounterValue: number | string;
}

export interface FiscalDayReport extends Omit<FiscalDaySummary, 'sales_total' | 'credit_notes_total'> {
  serial_no: string;
  taxpayer_name: string | null;
  taxpayer_tin: string | null;
  vat_number: string | null;
  branch_name: string | null;
  branch_address: string | null;
  close_hash: string | null;
  counters: FiscalCounter[];
  documents: { receipt_type: string; status: string; count: number; total: Dec }[];
}

export interface FiscalReceiptRow {
  id: number;
  sale_id: number;
  sale_number: number;
  source_type: string;
  receipt_type: string;
  currency: string;
  receipt_counter: number;
  receipt_global_no: number;
  invoice_no: string;
  receipt_date: string;
  receipt_total: Dec;
  status: 'pending' | 'submitted' | 'rejected' | string;
  error_message: string | null;
  validation_errors: { errorCode: string; errorMessage: string }[] | null;
  attempts: number;
  verification_code: string;
  fiscal_day_no: number;
  location_id: number;
  location_name: string;
}

/** Everything needed to print the fiscal part of a receipt. */
export interface FiscalDocument {
  id: number;
  simulation: boolean;
  receipt_type: string;
  title: string;
  source_type: 'sale' | 'return' | 'void' | string;
  taxpayer_name: string | null;
  taxpayer_tin: string | null;
  vat_number: string | null;
  branch_name: string | null;
  branch_address: string | null;
  device_id: number;
  serial_no: string;
  location_id: number;
  fiscal_day_no: number;
  receipt_counter: number;
  receipt_global_no: number;
  invoice_no: string;
  receipt_date: string;
  currency: string;
  total: Dec;
  lines_tax_inclusive: boolean;
  taxes: { code: string; percent: string | null; net: Dec; tax: Dec; gross: Dec }[];
  lines: { type: 'Sale' | 'Discount' | string; name: string; quantity: Dec; price: Dec; total: Dec; tax_code: string }[];
  payments: { money_type: string; amount: Dec }[];
  buyer: { buyerRegisterName?: string; buyerTIN?: string } | null;
  credit_note_for: { deviceID: number; receiptGlobalNo: number; fiscalDayNo: number } | null;
  notes: string | null;
  verification_code: string;
  qr_link: string;
  status: string;
  error_message: string | null;
}

/* ---------------------------------------------------------- product import */

/** One spreadsheet row, as text (the server reads the numbers). */
export interface ProductImportRow {
  line?: number;
  product?: string;
  variant?: string;
  sku?: string;
  barcode?: string;
  category?: string;
  unit?: string;
  price?: string;
  cost?: string;
  vat?: string;
  reorder_level?: string;
  opening_stock?: string;
}
export interface ProductImportRowResult {
  line: number;
  action: 'new_product' | 'new_variant' | 'update' | 'unchanged' | 'error';
  product: string;
  variant: string;
  changes: string[];
  errors: string[];
  warnings: string[];
}
export interface ProductImportReport {
  applied: boolean;
  summary: {
    new_products: number;
    new_variants: number;
    updated: number;
    unchanged: number;
    errors: number;
    warnings: number;
    categories_created: string[];
    stock_rows: number;
  };
  rows: ProductImportRowResult[];
}
export type ProductExportRow = Omit<ProductImportRow, 'line' | 'opening_stock'> & { on_hand: string };

/* ---------------------------------------------------------- quotes and invoices */

export type QuoteStatus = 'open' | 'accepted' | 'cancelled';

export interface QuoteLineInput {
  variant_id: number;
  quantity: Dec;
  unit_price: Dec;
  discount_amount?: Dec | null;
}

export interface QuoteInput {
  location_id: number;
  customer_id?: number | null;
  /** someone not in the customer list (ignored when customer_id is set) */
  customer_name?: string | null;
  /** YYYY-MM-DD */
  valid_until: string;
  notes?: string | null;
  items: QuoteLineInput[];
}

export interface QuoteSummary {
  id: number;
  quote_number: number;
  location_id: number;
  location_name: string;
  customer_id: number | null;
  customer_name: string | null;
  status: QuoteStatus;
  /** open and past its valid-until date */
  expired: boolean;
  valid_until: string;
  currency_code: string;
  total_amount: Dec;
  sale_id: number | null;
  sale_number: number | null;
  sale_status: string | null;
  created_at: string;
}

export interface QuoteItem {
  id: number;
  line_no: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  unit_code: string;
  quantity: Dec;
  unit_price: Dec;
  discount_amount: Dec;
  tax_rate: Dec;
  tax_code: string | null;
  tax_exempt: boolean;
  tax_amount: Dec;
  line_subtotal: Dec;
  line_total: Dec;
  /** the product's selling price now; null when it is no longer sold */
  current_price: Dec | null;
}

export interface Quote extends QuoteSummary {
  notes: string | null;
  subtotal: Dec;
  discount_total: Dec;
  tax_total: Dec;
  tax_inclusive: boolean;
  accepted_at: string | null;
  cancelled_at: string | null;
  created_by: string;
  created_by_name: string | null;
  updated_at: string;
  version: number;
  items: QuoteItem[];
}

export interface OverdueInvoice {
  sale_id: number;
  sale_number: number;
  customer_id: number;
  customer_name: string;
  sale_date: string;
  due_date: string;
  days_overdue: number;
  total_amount: Dec;
  outstanding_amount: Dec;
}

export interface OverdueSummary {
  count: number;
  total: Dec;
  items: OverdueInvoice[];
}

// ---- Lay-by ----
export type LaybyStatus = 'open' | 'completed' | 'cancelled';
/** How lay-by money comes in or goes back. */
export type LaybyMethod = 'cash' | 'card' | 'mobile_money' | 'bank_transfer' | 'other';

export interface LaybySummary {
  id: number;
  layby_number: number;
  location_id: number;
  location_name: string;
  customer_id: number;
  customer_name: string;
  customer_phone: string | null;
  status: LaybyStatus;
  /** open and past its last day to pay */
  overdue: boolean;
  /** null = no time limit */
  due_date: string | null;
  currency_code: string;
  total_amount: Dec;
  paid_amount: Dec;
  balance_due: Dec;
  sale_id: number | null;
  sale_number: number | null;
  created_at: string;
}

export interface LaybyItem {
  id: number;
  line_no: number;
  variant_id: number;
  product_name: string;
  variant_name: string;
  sku: string | null;
  unit_code: string;
  quantity: Dec;
  unit_price: Dec;
  discount_amount: Dec;
  tax_rate: Dec;
  tax_code: string | null;
  tax_exempt: boolean;
  tax_amount: Dec;
  line_subtotal: Dec;
  line_total: Dec;
}

export interface LaybyPayment {
  id: number;
  kind: 'payment' | 'refund';
  payment_method: LaybyMethod;
  amount: Dec;
  tendered_amount: Dec;
  change_given: Dec;
  reference: string | null;
  received_by: string;
  received_by_name: string | null;
  created_at: string;
}

export interface Layby extends LaybySummary {
  notes: string | null;
  subtotal: Dec;
  discount_total: Dec;
  tax_total: Dec;
  tax_inclusive: boolean;
  created_by: string;
  created_by_name: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  version: number;
  items: LaybyItem[];
  payments: LaybyPayment[];
}

export interface LaybyPaymentInput {
  payment_method: LaybyMethod;
  amount: Dec;
  tendered_amount?: Dec | null;
  reference?: string | null;
  register_id?: number | null;
  idempotency_key?: string;
}

export interface LaybyInput {
  location_id: number;
  customer_id: number;
  /** the shop's term when absent; set no_due_date for no time limit */
  due_date?: string | null;
  no_due_date?: boolean;
  notes?: string | null;
  items: { variant_id: number; quantity: Dec; unit_price: Dec; discount_amount?: Dec | null }[];
  deposit: LaybyPaymentInput;
}

export interface LaybySettings {
  min_deposit_percent: Dec;
  term_days: number;
}

export interface LaybyTotals {
  open_count: number;
  overdue_count: number;
  held_amount: Dec;
  balance_due: Dec;
}
