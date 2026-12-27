-- Lay-by: the customer chooses goods, pays a deposit and pays the rest over time; the goods are
-- taken off stock and kept aside. When everything is paid the customer collects them and the
-- lay-by becomes an ordinary completed sale (with its fiscal receipt), paid by the money the
-- lay-by already holds. Cancelled: the goods go back on stock and everything paid is refunded.

ALTER TABLE companies
    ADD COLUMN layby_min_deposit_percent NUMERIC(5,2) NOT NULL DEFAULT 10
        CHECK (layby_min_deposit_percent >= 0 AND layby_min_deposit_percent <= 100),
    ADD COLUMN layby_term_days INTEGER NOT NULL DEFAULT 90
        CHECK (layby_term_days >= 0 AND layby_term_days <= 3650);

CREATE TABLE layby_sequences (
    company_id  UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    next_number BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE laybys (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    layby_number    BIGINT NOT NULL,
    location_id     BIGINT NOT NULL,
    customer_id     BIGINT NOT NULL,
    status          VARCHAR(20) NOT NULL DEFAULT 'open',
    -- no date = no time limit
    due_date        DATE,
    notes           TEXT,
    currency_code   CHAR(3) NOT NULL,
    subtotal        NUMERIC(19,4) NOT NULL DEFAULT 0,
    discount_total  NUMERIC(19,4) NOT NULL DEFAULT 0,
    tax_total       NUMERIC(19,4) NOT NULL DEFAULT 0,
    total_amount    NUMERIC(19,4) NOT NULL DEFAULT 0,
    tax_inclusive   BOOLEAN NOT NULL DEFAULT FALSE,
    sale_id         BIGINT,
    completed_at    TIMESTAMPTZ,
    completed_by    UUID,
    cancelled_at    TIMESTAMPTZ,
    cancelled_by    UUID,
    cancel_reason   TEXT,
    created_by      UUID NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    version         INTEGER NOT NULL DEFAULT 1,
    idempotency_key UUID,
    CONSTRAINT uq_laybys_number UNIQUE (company_id, layby_number),
    CONSTRAINT uq_laybys_company_id UNIQUE (company_id, id),
    CONSTRAINT ck_laybys_status CHECK (status IN ('open', 'completed', 'cancelled')),
    CONSTRAINT ck_laybys_completed CHECK ((status = 'completed') = (sale_id IS NOT NULL)),
    CONSTRAINT fk_laybys_location FOREIGN KEY (location_id, company_id) REFERENCES inventory_locations(id, company_id),
    CONSTRAINT fk_laybys_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
    CONSTRAINT fk_laybys_sale FOREIGN KEY (sale_id) REFERENCES sales(id)
);
CREATE UNIQUE INDEX uq_laybys_idempotency ON laybys (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_laybys_company_created ON laybys (company_id, created_at DESC);
CREATE INDEX idx_laybys_open ON laybys (company_id, due_date) WHERE status = 'open';
CREATE INDEX idx_laybys_customer ON laybys (company_id, customer_id);

CREATE TABLE layby_items (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL,
    layby_id        BIGINT NOT NULL,
    line_no         INTEGER NOT NULL,
    variant_id      BIGINT NOT NULL REFERENCES product_variants(id),
    product_name    VARCHAR(255) NOT NULL,
    variant_name    VARCHAR(255) NOT NULL,
    sku             VARCHAR(100),
    barcode         VARCHAR(100),
    unit_code       VARCHAR(20) NOT NULL,
    unit_name       VARCHAR(100) NOT NULL,
    -- whether the goods were taken off stock (products that track stock)
    stock_taken     BOOLEAN NOT NULL,
    quantity        NUMERIC(19,4) NOT NULL CHECK (quantity > 0),
    unit_price      NUMERIC(19,4) NOT NULL CHECK (unit_price >= 0),
    discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    tax_rate        NUMERIC(9,4) NOT NULL DEFAULT 0,
    tax_code        VARCHAR(10),
    tax_exempt      BOOLEAN NOT NULL DEFAULT FALSE,
    tax_inclusive   BOOLEAN NOT NULL DEFAULT FALSE,
    tax_amount      NUMERIC(19,4) NOT NULL DEFAULT 0,
    line_subtotal   NUMERIC(19,4) NOT NULL,
    line_total      NUMERIC(19,4) NOT NULL,
    CONSTRAINT fk_layby_items_layby FOREIGN KEY (company_id, layby_id) REFERENCES laybys(company_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_layby_items_line UNIQUE (layby_id, line_no)
);

-- Money in (payments, the deposit is the first) and out (the refund when cancelled).
CREATE TABLE layby_payments (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL,
    layby_id        BIGINT NOT NULL,
    kind            VARCHAR(10) NOT NULL,
    payment_method  VARCHAR(30) NOT NULL,
    amount          NUMERIC(19,4) NOT NULL,
    tendered_amount NUMERIC(19,4) NOT NULL,
    change_given    NUMERIC(19,4) NOT NULL DEFAULT 0,
    reference       VARCHAR(200),
    currency_code   CHAR(3) NOT NULL,
    cash_session_id BIGINT REFERENCES cash_register_sessions(id),
    received_by     UUID NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    idempotency_key UUID,
    CONSTRAINT fk_layby_payments_layby FOREIGN KEY (company_id, layby_id) REFERENCES laybys(company_id, id) ON DELETE CASCADE,
    CONSTRAINT ck_layby_payments_kind CHECK (kind IN ('payment', 'refund')),
    CONSTRAINT ck_layby_payments_method CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer', 'other')),
    CONSTRAINT ck_layby_payments_amount CHECK (amount > 0 AND tendered_amount >= amount AND change_given >= 0),
    CONSTRAINT ck_layby_payments_cash_session CHECK ((payment_method = 'cash') = (cash_session_id IS NOT NULL))
);
CREATE UNIQUE INDEX uq_layby_payments_idempotency ON layby_payments (company_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_layby_payments_layby ON layby_payments (company_id, layby_id);
CREATE INDEX idx_layby_payments_session ON layby_payments (cash_session_id) WHERE cash_session_id IS NOT NULL;

-- Paid so far (payments less refunds) per lay-by.
CREATE VIEW layby_balances AS
SELECT l.company_id, l.id AS layby_id, l.total_amount,
       COALESCE(SUM(p.amount) FILTER (WHERE p.kind = 'payment'), 0)
         - COALESCE(SUM(p.amount) FILTER (WHERE p.kind = 'refund'), 0) AS paid_amount,
       l.total_amount
         - (COALESCE(SUM(p.amount) FILTER (WHERE p.kind = 'payment'), 0)
            - COALESCE(SUM(p.amount) FILTER (WHERE p.kind = 'refund'), 0)) AS balance_due
  FROM laybys l
  LEFT JOIN layby_payments p ON p.layby_id = l.id AND p.company_id = l.company_id
 GROUP BY l.company_id, l.id, l.total_amount;

-- The goods leave stock when the lay-by opens and come back if it is cancelled.
ALTER TABLE stock_movements DROP CONSTRAINT chk_movements_type;
ALTER TABLE stock_movements ADD CONSTRAINT chk_movements_type CHECK (movement_type IN (
    'opening_balance', 'purchase_receipt', 'sale', 'sale_return', 'purchase_return',
    'adjustment_in', 'adjustment_out', 'transfer_in', 'transfer_out', 'count_adjustment',
    'layby', 'layby_cancel'
));

-- The completed sale is paid by the money the lay-by holds (counted in the tills when it came in).
ALTER TABLE sale_payments DROP CONSTRAINT chk_sale_payment_method;
ALTER TABLE sale_payments ADD CONSTRAINT chk_sale_payment_method CHECK (payment_method IN (
    'cash', 'card', 'mobile_money', 'other', 'layby'
));
