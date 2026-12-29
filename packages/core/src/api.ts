import { ApiError, HttpClient, type Query } from './http';
import { fetchPage } from './pagination';
import { uuid } from './uuid';
import type {
  ProductImportRow, ProductImportReport, ProductExportRow,
  PushCheckReport,
  PushDevice,
  PushSendReport,
  AccountBalance, ShopLogo, ApplyPaymentsResult, AdjustmentType, AlertsReport, SyncBootstrap, SyncPullPage, SyncPushOperation, SyncPushResult, StockCount, StockCountLineInput, StockCountSummary, AuditEntry, CashRegister, Category, Company, Customer, DashboardReport,
  Dec, Expense, Location, Page, Permission, Product, ProductInput, PurchaseOrder, Role, Sale,
  SalesSummaryReport, StatementLine, StockMovement, StockRow, Supplier, Unit, UserRow, Variant, VariantInput,
  OutstandingSale, CustomerInput, SupplierInput, PartyPaymentInput, PostingResult, PaymentDetail, SupplierInvoice,
  SupplierInvoiceInput, PurchaseOrderInput, GoodsReceipt, SaleLineInput, SalePaymentInput, ItemCondition,
  SaleReturn, SaleRefund, SaleVoid, PaymentMethod, AccountMethod, ExpenseInput, ExpenseSummary, CashSession, CashSessionSummary, CurrencyAmount, CurrencySettings, ExchangeRate, StockTransfer, StockTransferSummary, TransferStatus,
  CashMovement, CashMovementType, ReportData, ReportQuery, ShopInput, SyncOperation, TaxSettings, TaxRate, SaleAccount,
  FiscalStatus, FiscalDaySummary, FiscalDayReport, FiscalReceiptRow, FiscalDocument,
  Quote, QuoteInput, QuoteSummary, OverdueSummary,
  Layby, LaybyInput, LaybyPaymentInput, LaybySettings, LaybySummary, LaybyTotals, LaybyMethod,
} from './types';

export interface PageArgs {
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}
const pg = (a: PageArgs) => [a.page ?? 0, a.pageSize ?? 25, a.signal] as const;

export interface RegisterShopInput {
  companyName: string;
  currency: string;
  ownerName: string;
  username: string;
  email: string;
  password: string;
}

/** Typed access to the ChimpPOS REST API. One method per endpoint; no UI concerns. */
export function createApi(http: HttpClient) {
  return {
    units: { list: () => http.get<Unit[]>('/units') },

    categories: {
      list: () => http.get<Category[]>('/categories'),
      create: (b: { name: string; description?: string | null; parent_id?: number | null }) =>
        http.post<Category>('/categories', b),
      update: (
        id: number,
        b: { expected_version: number; name: string; description?: string | null; parent_id?: number | null; is_active: boolean },
      ) => http.put<Category>(`/categories/${id}`, b),
    },

    locations: {
      /** The branches the signed-in person works at (every branch for most people). */
      list: () => http.get<Location[]>('/locations'),
      /** Every location of the shop, e.g. where stock may be sent. */
      listAll: () => http.get<Location[]>('/locations', { all: true }),
      create: (b: { name: string; code: string; location_type?: string; address?: string | null }) =>
        http.post<Location>('/locations', b),
      update: (
        id: number,
        b: { expected_version: number; name: string; location_type?: string; address?: string | null; is_active: boolean },
      ) => http.put<Location>(`/locations/${id}`, b),
    },

    products: {
      /** Bulk import: `validate` previews (saves nothing); `apply` saves only when no row has an error. */
      import: (b: { mode: 'validate' | 'apply'; location_id?: number; rows: ProductImportRow[] }) =>
        http.post<ProductImportReport>('/products/import', b, { timeoutMs: 180_000 }),
      export: () => http.get<{ items: ProductExportRow[] }>('/products/export'),
      page: (a: PageArgs & { search?: string; categoryId?: number }) =>
        fetchPage<Product>(http, '/products', { search: a.search, category_id: a.categoryId }, ...pg(a)),
      get: (id: number) => http.get<Product>(`/products/${id}`),
      create: (product: ProductInput, variant: VariantInput) =>
        http.post<Product>('/products', { ...product, variant }),
      /** The backend updates the product together with its default variant. */
      update: (id: number, product: ProductInput, defaultVariant: VariantInput) =>
        http.put<Product>(`/products/${id}`, { ...product, variant: defaultVariant }),
      archive: (id: number) => http.delete<void>(`/products/${id}`),
      variants: {
        list: (productId: number) => http.get<Variant[]>(`/products/${productId}/variants`),
        create: (productId: number, v: VariantInput) => http.post<Variant>(`/products/${productId}/variants`, v),
        update: (productId: number, variantId: number, v: VariantInput & { expected_version: number }) =>
          http.put<Variant>(`/products/${productId}/variants/${variantId}`, v),
        deactivate: (productId: number, variantId: number) =>
          http.delete<void>(`/products/${productId}/variants/${variantId}`),
      },
    },

    inventory: {
      stockPage: (a: PageArgs & { locationId?: number; variantId?: number }) =>
        fetchPage<StockRow>(http, '/inventory/stock', { location_id: a.locationId, variant_id: a.variantId }, ...pg(a)),
      movementsPage: (a: PageArgs & { locationId?: number; variantId?: number }) =>
        fetchPage<StockMovement>(http, '/inventory/movements', { location_id: a.locationId, variant_id: a.variantId }, ...pg(a)),
      /** `quantity_delta` must be positive for adjustment_in, negative for adjustment_out. */
      adjust: (b: {
        location_id: number;
        variant_id: number;
        movement_type: AdjustmentType;
        quantity_delta: Dec;
        notes?: string | null;
        idempotency_key?: string;
      }) =>
        http.post<{ movement_id: number; variant_id: number }>('/inventory/adjustments', {
          ...b,
          idempotency_key: b.idempotency_key ?? uuid(),
        }),
      transfers: (q: { status?: TransferStatus; locationId?: number; limit?: number; offset?: number } = {}) =>
        http.get<StockTransferSummary[]>('/inventory/transfers', { status: q.status, location_id: q.locationId, limit: q.limit, offset: q.offset }),
      transfer: (id: number) => http.get<StockTransfer>(`/inventory/transfers/${id}`),
      /** Reuse the same idempotency key when retrying: a lost response can never send stock twice. */
      sendTransfer: (b: { from_location_id: number; to_location_id: number; notes?: string | null; items: { variant_id: number; quantity: Dec }[]; idempotency_key: string; receive_now?: boolean }) =>
        http.post<StockTransfer>('/inventory/transfers', b),
      /** Lines left out of `items` arrived in full. */
      receiveTransfer: (id: number, b: { expected_version: number; items?: { item_id: number; quantity_received: Dec }[]; notes?: string | null }) =>
        http.post<StockTransfer>(`/inventory/transfers/${id}/receive`, b),
      counts: (q: { locationId?: number; limit?: number; offset?: number } = {}) =>
        http.get<StockCountSummary[]>('/inventory/counts', { location_id: q.locationId, limit: q.limit, offset: q.offset }),
      count: (id: number) => http.get<StockCount>(`/inventory/counts/${id}`),
      /** Reuse the same idempotency key when retrying: a lost response can never post the count twice. */
      postCount: (b: { location_id: number; notes?: string | null; items: StockCountLineInput[]; idempotency_key: string }) =>
        http.post<StockCount>('/inventory/counts', b),
      cancelTransfer: (id: number, b: { expected_version: number; reason: string }) =>
        http.post<StockTransfer>(`/inventory/transfers/${id}/cancel`, b),
    },

    customers: {
      page: (a: PageArgs & { search?: string; active?: boolean }) =>
        fetchPage<Customer>(http, '/customers', { search: a.search, is_active: a.active }, ...pg(a)),
      create: (b: CustomerInput) => http.post<Customer>('/customers', b),
      /** A cashier adds a customer at the till (only in shops that allow it: `company.till_can_add_customers`). */
      tillCreate: (b: { name: string; phone?: string | null; tax_number?: string | null }) => http.post<Customer>('/customers/till', b),
      update: (id: number, b: CustomerInput & { expected_version: number; is_active: boolean }) =>
        http.put<Customer>(`/customers/${id}`, b),
      creditPolicy: (id: number, b: { expected_version: number; credit_enabled: boolean; credit_limit: Dec; payment_terms_days: number }) =>
        http.patch<Customer>(`/customers/${id}/credit-policy`, b),
      account: (id: number) => http.get<AccountBalance>(`/customers/${id}/account`),
      statement: (id: number, a: PageArgs) => fetchPage<StatementLine>(http, `/customers/${id}/statement`, {}, ...pg(a)),
      outstanding: (id: number, a: PageArgs) =>
        fetchPage<OutstandingSale>(http, `/customers/${id}/outstanding-sales`, {}, ...pg(a)),
      /** Unpaid customer sales past their due date (every customer), oldest first. */
      overdue: (limit = 50) => http.get<OverdueSummary>('/customers/overdue', { limit }),
      pay: (id: number, b: PartyPaymentInput) =>
        http.post<PostingResult>(`/customers/${id}/payments`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      /** Apply money already received (`unapplied_amount` from `account`) to unpaid sales. */
      applyPayments: (id: number, b: { unapplied_amount: Dec; allocations: { document_id: number; amount: Dec }[] }) =>
        http.post<ApplyPaymentsResult>(`/customers/${id}/apply-payments`, b),
      creditNote: (id: number, b: { idempotency_key?: string; document_id?: number | null; amount: Dec; reason: string }) =>
        http.post<PostingResult>(`/customers/${id}/credit-notes`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      payment: (paymentId: number) => http.get<PaymentDetail>(`/customer-payments/${paymentId}`),
      reversePayment: (paymentId: number, b: PaymentReversalInput) =>
        http.post<{ reversal_id: number; replayed: boolean }>(`/customer-payments/${paymentId}/reversals`, b),
      reverseCreditNote: (noteId: number, b: { idempotency_key: string; amount: Dec; reason: string }) =>
        http.post<{ reversal_id: number; replayed: boolean }>(`/customer-credit-notes/${noteId}/reversals`, b),
    },

    suppliers: {
      page: (a: PageArgs & { search?: string; active?: boolean }) =>
        fetchPage<Supplier>(http, '/suppliers', { search: a.search, is_active: a.active }, ...pg(a)),
      create: (b: SupplierInput) => http.post<Supplier>('/suppliers', b),
      update: (id: number, b: SupplierInput & { expected_version: number; is_active: boolean }) =>
        http.put<Supplier>(`/suppliers/${id}`, b),
      account: (id: number) => http.get<AccountBalance>(`/suppliers/${id}/account`),
      statement: (id: number, a: PageArgs) => fetchPage<StatementLine>(http, `/suppliers/${id}/statement`, {}, ...pg(a)),
      outstanding: (id: number, a: PageArgs) =>
        fetchPage<OutstandingSale>(http, `/suppliers/${id}/outstanding-invoices`, {}, ...pg(a)),
      invoices: (id: number, a: PageArgs) => fetchPage<SupplierInvoice>(http, `/suppliers/${id}/invoices`, {}, ...pg(a)),
      invoice: (invoiceId: number) => http.get<SupplierInvoice>(`/supplier-invoices/${invoiceId}`),
      createInvoice: (id: number, b: SupplierInvoiceInput) =>
        http.post<PostingResult>(`/suppliers/${id}/invoices`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      pay: (id: number, b: PartyPaymentInput) =>
        http.post<PostingResult>(`/suppliers/${id}/payments`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      creditNote: (id: number, b: { idempotency_key?: string; document_id?: number | null; amount: Dec; reason: string }) =>
        http.post<PostingResult>(`/suppliers/${id}/credit-notes`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      payment: (paymentId: number) => http.get<PaymentDetail>(`/supplier-payments/${paymentId}`),
      reversePayment: (paymentId: number, b: PaymentReversalInput) =>
        http.post<{ reversal_id: number; replayed: boolean }>(`/supplier-payments/${paymentId}/reversals`, b),
      reverseCreditNote: (noteId: number, b: { idempotency_key: string; amount: Dec; reason: string }) =>
        http.post<{ reversal_id: number; replayed: boolean }>(`/supplier-credit-notes/${noteId}/reversals`, b),
    },

    purchases: {
      page: (a: PageArgs & { supplierId?: number; status?: string }) =>
        fetchPage<PurchaseOrder>(http, '/purchases', { supplier_id: a.supplierId, status: a.status }, ...pg(a)),
      get: (id: number) => http.get<PurchaseOrder>(`/purchases/${id}`),
      create: (b: PurchaseOrderInput) => http.post<PurchaseOrder>('/purchases', b),
      update: (id: number, b: PurchaseOrderInput & { expected_version: number }) => http.put<PurchaseOrder>(`/purchases/${id}`, b),
      submit: (id: number) => http.post<void>(`/purchases/${id}/submit`),
      cancel: (id: number) => http.post<void>(`/purchases/${id}/cancel`),
      receipts: (id: number) => http.get<GoodsReceipt[]>(`/purchases/${id}/receipts`),
      receive: (id: number, b: { location_id: number; idempotency_key?: string; notes?: string | null; items: { purchase_order_item_id: number; quantity_received: Dec; unit_cost?: Dec | null }[] }) =>
        http.post<GoodsReceipt>(`/purchases/${id}/receipts`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
    },

    sales: {
      /** `today`: only sales completed today, in the shop's time zone. */
      page: (a: PageArgs & { status?: string; locationId?: number; today?: boolean }) =>
        fetchPage<Sale>(http, '/sales', { status: a.status, location_id: a.locationId, today: a.today || undefined }, ...pg(a)),
      get: (id: number) => http.get<Sale>(`/sales/${id}`),
      create: (b: { location_id: number; customer_id?: number | null; currency_code?: string | null; exchange_rate?: Dec | null; notes?: string | null; items: SaleLineInput[] }) =>
        http.post<Sale>('/sales', b),
      update: (id: number, b: { expected_version: number; location_id: number; customer_id?: number | null; currency_code?: string | null; exchange_rate?: Dec | null; notes?: string | null; items: SaleLineInput[] }) =>
        http.put<Sale>(`/sales/${id}`, b),
      /** Reuse the same idempotency key when retrying a checkout that may have reached the server. */
      checkout: (id: number, b: { expected_version: number; idempotency_key: string; register_id?: number | null; payments: SalePaymentInput[] }) =>
        http.post<Sale>(`/sales/${id}/checkout`, b),
      cancel: (id: number) => http.post<void>(`/sales/${id}/cancel`),
      receipt: (id: number) => http.get<Sale>(`/sales/${id}/receipt`),
      returns: (id: number) => http.get<SaleReturn[]>(`/sales/${id}/returns`),
      createReturn: (id: number, b: { reason: string; notes?: string | null; idempotency_key: string; items: { sale_item_id: number; quantity: Dec; item_condition: ItemCondition }[] }) =>
        http.post<SaleReturn>(`/sales/${id}/returns`, b),
      refundReturn: (returnId: number, b: { idempotency_key: string; payment_method: PaymentMethod; amount: Dec; register_id?: number | null; reference?: string | null; notes?: string | null }) =>
        http.post<SaleRefund>(`/sales/returns/${returnId}/refunds`, b),
      refunds: (id: number) => http.get<SaleRefund[]>(`/sales/${id}/refunds`),
      /** For a sale with a customer: what it still owes and how much money may be refunded now. */
      account: (id: number) => http.get<SaleAccount>(`/sales/${id}/account`),
      getVoid: (id: number) => http.get<SaleVoid>(`/sales/${id}/void`),
      void: (id: number, b: { idempotency_key: string; reason: string; notes?: string | null; register_id?: number | null; refunds: { payment_method: PaymentMethod; amount: Dec; reference?: string | null }[] }) =>
        http.post<SaleVoid>(`/sales/${id}/void`, b),
    },

    quotes: {
      /** status: open (still valid) | expired | accepted | cancelled */
      page: (a: PageArgs & { status?: string; customerId?: number; search?: string }) =>
        fetchPage<QuoteSummary>(http, '/quotes', { status: a.status, customer_id: a.customerId, search: a.search || undefined }, ...pg(a)),
      get: (id: number) => http.get<Quote>(`/quotes/${id}`),
      create: (b: QuoteInput) => http.post<Quote>('/quotes', b),
      update: (id: number, b: QuoteInput & { expected_version: number }) => http.put<Quote>(`/quotes/${id}`, b),
      cancel: (id: number, expected_version: number) => http.post<Quote>(`/quotes/${id}/cancel`, { expected_version }),
      /** Accepts the quote: a draft sale with these prices (quantities from the quote), finished at the till. */
      convert: (id: number, b: { expected_version: number; location_id?: number | null; lines: { line_no: number; unit_price: Dec; discount_amount?: Dec | null }[] }) =>
        http.post<{ quote: Quote; sale: Sale }>(`/quotes/${id}/convert`, b),
    },

    laybys: {
      /** status: open | overdue | completed | cancelled */
      page: (a: PageArgs & { status?: string; customerId?: number; search?: string }) =>
        fetchPage<LaybySummary>(http, '/laybys', { status: a.status, customer_id: a.customerId, search: a.search || undefined }, ...pg(a)),
      get: (id: number) => http.get<Layby>(`/laybys/${id}`),
      totals: () => http.get<LaybyTotals>('/laybys/totals'),
      /** Opens a lay-by with its deposit; the goods leave stock. */
      create: (b: LaybyInput) => http.post<Layby>('/laybys', { ...b, deposit: { ...b.deposit, idempotency_key: b.deposit.idempotency_key ?? uuid() } }),
      pay: (id: number, b: LaybyPaymentInput) => http.post<Layby>(`/laybys/${id}/payments`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      /** Fully paid: the goods go to the customer and the lay-by becomes a completed sale. */
      collect: (id: number, expected_version: number) => http.post<{ layby: Layby; sale: Sale }>(`/laybys/${id}/collect`, { expected_version }),
      /** Refunds everything paid (one method) and puts the goods back on stock. */
      cancel: (id: number, b: { expected_version: number; reason: string; refund_method: LaybyMethod; reference?: string | null; register_id?: number | null; idempotency_key?: string }) =>
        http.post<Layby>(`/laybys/${id}/cancel`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      settings: () => http.get<LaybySettings>('/shop/layby'),
      saveSettings: (b: LaybySettings) => http.put<LaybySettings>('/shop/layby', b),
    },

    expenses: {
      page: (a: PageArgs & { from?: string; to?: string; category?: string; status?: string }) =>
        fetchPage<Expense>(http, '/expenses', { from: a.from, to: a.to, category: a.category, status: a.status }, ...pg(a)),
      get: (id: number) => http.get<Expense>(`/expenses/${id}`),
      summary: (q: { from?: string; to?: string }) => http.get<ExpenseSummary>('/expenses/summary', q),
      create: (b: ExpenseInput) =>
        http.post<{ expense: Expense; replayed: boolean }>('/expenses', { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      void: (id: number, b: { expected_version: number; reason: string }) => http.post<Expense>(`/expenses/${id}/void`, b),
    },

    cash: {
      registers: () => http.get<CashRegister[]>('/cash-registers'),
      createRegister: (b: { location_id: number; code: string; name: string }) => http.post<CashRegister>('/cash-registers', b),
      /** Switch a register off (no new shifts; not while its shift is open) or back on. */
      setRegisterActive: (registerId: number, active: boolean) => http.put<CashRegister>(`/cash-registers/${registerId}/active`, { active }),
      /** The open session of a register, or null when the register is closed. */
      openSession: async (registerId: number): Promise<CashSession | null> => {
        try {
          return await http.get<CashSession>(`/cash-registers/${registerId}/sessions/open`);
        } catch (e) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 409)) return null;
          throw e;
        }
      },
      open: (registerId: number, b: { opening_float: Dec; opening_notes?: string | null; currency_floats?: CurrencyAmount[] }) =>
        http.post<CashSession>(`/cash-registers/${registerId}/sessions`, b),
      session: (id: number) => http.get<CashSession>(`/cash-sessions/${id}`),
      summary: (id: number) => http.get<CashSessionSummary>(`/cash-sessions/${id}/summary`),
      movements: (id: number) => http.get<CashMovement[]>(`/cash-sessions/${id}/movements`),
      addMovement: (id: number, b: { movement_type: CashMovementType; amount: Dec; currency_code?: string | null; reference?: string | null; notes?: string | null; idempotency_key?: string }) =>
        http.post<CashMovement>(`/cash-sessions/${id}/movements`, { ...b, idempotency_key: b.idempotency_key ?? uuid() }),
      close: (id: number, b: { closing_cash_count: Dec; closing_notes?: string | null; currency_counts?: CurrencyAmount[] }) =>
        http.post<CashSession>(`/cash-sessions/${id}/close`, b),
    },

    currencies: {
      get: () => http.get<CurrencySettings>('/currencies'),
      add: (b: { currency_code: string; rate?: Dec | null }) => http.post<CurrencySettings>('/currencies', b),
      setActive: (code: string, is_active: boolean) => http.put<CurrencySettings>(`/currencies/${code}`, { is_active }),
      rates: (code: string, limit = 60) => http.get<ExchangeRate[]>(`/currencies/${code}/rates`, { limit }),
      addRate: (code: string, b: { rate: Dec; notes?: string | null }) => http.post<ExchangeRate>(`/currencies/${code}/rates`, b),
    },

    /** alerts on the owner's phone (Expo push tokens) */
    notifications: {
      register: (b: { token: string; platform: 'ios' | 'android'; device_name?: string | null }) =>
        http.post<PushDevice>('/notifications/devices', b),
      unregister: (token: string) => http.post<void>('/notifications/devices/remove', { token }),
      test: () => http.post<PushSendReport>('/notifications/test'),
      check: () => http.post<PushCheckReport>('/notifications/check'),
    },
    reports: {
      /** `location_id`: one branch; without it, every branch the user works at. */
      dashboard: (q: { location_id?: number; threshold?: string } = {}) => http.get<DashboardReport>('/reports/dashboard', q as Query),
      /** What the owner should look at: low and out of stock, till shortfalls, overdue orders, voids, … */
      alerts: (q: { location_id?: number } = {}) => http.get<AlertsReport>('/reports/alerts', q as Query),
      salesSummary: (q: { from?: string; to?: string; interval?: 'day' | 'week' | 'month'; location_id?: number }) =>
        http.get<SalesSummaryReport>('/reports/sales/summary', q),
      /** Any report under /reports, e.g. `get('sales/by-product', {from, to})`. */
      get: (name: string, q: ReportQuery = {}) => http.get<ReportData>(`/reports/${name}`, q as Query),
    },

    shop: {
      get: () => http.get<Company>('/shop'),
      update: (b: ShopInput) => http.put<Company>('/shop', b),
      /** Any signed-in user; `data_url` is null when the shop has no logo. */
      logo: () => http.get<ShopLogo>('/shop/logo'),
      /** A PNG, JPEG or WebP data URL of at most 256 KB (settings.manage). */
      setLogo: (data_url: string) => http.put<ShopLogo>('/shop/logo', { data_url }),
      removeLogo: () => http.delete<void>('/shop/logo'),
      /** Whether cashiers may add customers at the till (settings.manage). */
      setTillCustomers: (enabled: boolean) => http.put<{ till_can_add_customers: boolean }>('/shop/till-customers', { enabled }),
    },

    users: {
      page: (a: PageArgs) => fetchPage<UserRow>(http, '/users', {}, ...pg(a)),
      get: (id: string) => http.get<UserRow>(`/users/${id}`),
      create: (b: { name: string; username: string; email?: string | null; initial_password: string; role_ids: string[] }) =>
        http.post<UserRow>('/users', b),
      update: (id: string, b: { expected_version: number; name: string; email?: string | null; status: string }) =>
        http.put<UserRow>(`/users/${id}`, b),
      setRoles: (id: string, roleIds: string[]) => http.put<UserRow>(`/users/${id}/roles`, { role_ids: roleIds }),
      /** Every branch, or only the listed ones. You cannot limit your own branches. */
      setLocations: (id: string, b: { all_locations: boolean; location_ids?: number[] }) => http.put<UserRow>(`/users/${id}/locations`, b),
      resetPassword: (id: string, b: { new_password: string; require_change?: boolean }) =>
        http.post<void>(`/users/${id}/reset-password`, b),
    },
    roles: {
      list: () => http.get<Role[]>('/roles'),
      get: (id: string) => http.get<Role>(`/roles/${id}`),
      /** Custom role (built-in roles cannot be changed). roles.manage / settings.manage cannot be granted. */
      create: (b: { name: string; description?: string | null; permission_ids: string[] }) => http.post<Role>('/roles', b),
      setPermissions: (id: string, b: { expected_version: number; permission_ids: string[] }) =>
        http.put<Role>(`/roles/${id}/permissions`, b),
    },
    permissions: { list: () => http.get<Permission[]>('/permissions') },

    tax: {
      settings: () => http.get<TaxSettings>('/tax/settings'),
      updateSettings: (b: { expected_version: number; vat_registered: boolean; tin: string | null; vat_number: string | null; prices_include_tax: boolean }) =>
        http.put<TaxSettings>('/tax/settings', b),
      rates: () => http.get<TaxRate[]>('/tax/rates'),
      createRate: (b: { code: string; name: string; percent: Dec | null; is_default?: boolean }) => http.post<TaxRate>('/tax/rates', b),
      updateRate: (id: number, b: { expected_version: number; name: string; percent: Dec | null; is_default: boolean; is_active: boolean }) =>
        http.put<TaxRate>(`/tax/rates/${id}`, b),
    },

    fiscal: {
      status: () => http.get<FiscalStatus>('/fiscal/status'),
      /** Built-in FDMS simulator (training and demonstrations; receipts are not fiscal tax invoices). */
      /**
       * Built-in FDMS simulator (training and demonstrations; receipts are not fiscal tax invoices).
       * Devices are per branch: `location_id` picks the branch (absent: the shop's default location).
       */
      setupSimulation: (b: { location_id?: number } = {}) => http.post<FiscalStatus>('/fiscal/devices/simulation', b),
      registerZimra: (b: { location_id?: number; environment: 'test' | 'production'; device_id: number; serial_no: string; activation_key: string; model_name?: string; model_version?: string }) =>
        http.post<FiscalStatus>('/fiscal/devices/zimra', b),
      /** `location_id` may be left out only while the shop has a single device. */
      retire: (b: { location_id?: number } = {}) => http.post<FiscalStatus>('/fiscal/devices/retire', b),
      closeDay: (b: { location_id?: number } = {}) => http.post<FiscalStatus>('/fiscal/days/close', b),
      /** Close the branch's day by itself at `time` (shop time, HH:MM). */
      autoClose: (b: { location_id?: number; enabled: boolean; time: string }) => http.post<FiscalStatus>('/fiscal/auto-close', b),
      /** Sends whatever is waiting, at every branch. */
      sync: () => http.post<FiscalStatus>('/fiscal/sync'),
      days: (q: { location_id?: number; limit?: number; offset?: number } = {}) => http.get<FiscalDaySummary[]>('/fiscal/days', q),
      day: (id: number) => http.get<FiscalDayReport>(`/fiscal/days/${id}`),
      receipts: (q: { status?: string; day_id?: number; location_id?: number; limit?: number; offset?: number } = {}) => http.get<FiscalReceiptRow[]>('/fiscal/receipts', q),
      forSale: (saleId: number) => http.get<FiscalDocument[]>(`/sales/${saleId}/fiscal`),
    },

    sync: {
      bootstrap: () => http.get<SyncBootstrap>('/sync/bootstrap'),
      /** One page of an entity's change feed; pass the saved cursor (none = from the start). */
      /** Several feeds in one request: each feed's cursor (null: from the start); feeds with has_more are asked again. */
      pullMany: (feeds: Record<string, string | null>, opts: { limit?: number; taxRates?: boolean } = {}) =>
        http.post<{ feeds: Record<string, SyncPullPage<Record<string, unknown>>>; tax_rates?: TaxRate[]; server_time: string }>('/sync/pull', { feeds, limit: opts.limit ?? 1000, tax_rates: opts.taxRates ?? false }),
      pull: <T = Record<string, unknown>>(entity: string, cursor?: string | null, limit = 1000) =>
        http.get<SyncPullPage<T>>(`/sync/pull/${entity}`, { cursor: cursor ?? undefined, limit }),
      /** Up to max_operations_per_push operations, in the order they happened. Safe to resend unchanged. */
      push: (deviceId: string, operations: SyncPushOperation[]) =>
        http.post<{ results: SyncPushResult[]; server_time: string }>('/sync/push', { device_id: deviceId, operations }),
      operations: (a: PageArgs & { status?: string }) =>
        fetchPage<SyncOperation>(http, '/sync/operations', { status: a.status }, ...pg(a)),
      retry: (id: number, runAsReviewer = false) =>
        http.post<SyncOperation>(`/sync/operations/${id}/retry`, { run_as_reviewer: runAsReviewer }),
      dismiss: (id: number, note: string) => http.post<SyncOperation>(`/sync/operations/${id}/dismiss`, { note }),
    },

    audit: {
      page: (a: PageArgs & { userId?: string }) => fetchPage<AuditEntry>(http, '/audit-logs', { user_id: a.userId }, ...pg(a)),
    },
  };
}

export interface PaymentReversalInput {
  idempotency_key: string;
  amount: Dec;
  payment_method: AccountMethod;
  cash_session_id?: number | null;
  reason: string;
  allocations: { allocation_id: number; amount: Dec; idempotency_key: string }[];
}

export type Api = ReturnType<typeof createApi>;

/** Public (unauthenticated) calls used by the first-run setup screen. */
export function createPublicApi(http: HttpClient) {
  return {
    registerShop: (i: RegisterShopInput) =>
      http.post<{ company_id: string }>(
        '/auth/register',
        {
          company: { name: i.companyName, default_currency: i.currency },
          owner: { name: i.ownerName, username: i.username, email: i.email, password: i.password },
        },
        { auth: false },
      ),
  };
}
