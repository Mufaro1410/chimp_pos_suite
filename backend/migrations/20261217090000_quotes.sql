-- Quotes: "if you buy these, it will cost this much, valid until <date>". Nothing is sold and no
-- stock moves. An accepted quote becomes a draft sale (the till finishes it); prices can be kept
-- or changed to today's prices at that point.
CREATE TABLE quote_sequences (
    company_id  UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    next_number BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE quotes (
    id             BIGSERIAL PRIMARY KEY,
    company_id     UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    quote_number   BIGINT NOT NULL,
    location_id    BIGINT NOT NULL,
    customer_id    BIGINT,
    -- for someone who is not (yet) a customer in the shop's list
    customer_name  VARCHAR(200),
    status         VARCHAR(20) NOT NULL DEFAULT 'open',
    valid_until    DATE NOT NULL,
    notes          TEXT,
    currency_code  CHAR(3) NOT NULL,
    subtotal       NUMERIC(19,4) NOT NULL DEFAULT 0,
    discount_total NUMERIC(19,4) NOT NULL DEFAULT 0,
    tax_total      NUMERIC(19,4) NOT NULL DEFAULT 0,
    total_amount   NUMERIC(19,4) NOT NULL DEFAULT 0,
    tax_inclusive  BOOLEAN NOT NULL DEFAULT FALSE,
    sale_id        BIGINT,
    accepted_at    TIMESTAMPTZ,
    accepted_by    UUID,
    cancelled_at   TIMESTAMPTZ,
    cancelled_by   UUID,
    created_by     UUID NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    version        INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT uq_quotes_number UNIQUE (company_id, quote_number),
    CONSTRAINT uq_quotes_company_id UNIQUE (company_id, id),
    CONSTRAINT ck_quotes_status CHECK (status IN ('open', 'accepted', 'cancelled')),
    CONSTRAINT ck_quotes_customer_name CHECK (customer_name IS NULL OR length(btrim(customer_name)) > 0),
    CONSTRAINT fk_quotes_location FOREIGN KEY (location_id, company_id) REFERENCES inventory_locations(id, company_id),
    CONSTRAINT fk_quotes_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
    CONSTRAINT fk_quotes_sale FOREIGN KEY (sale_id) REFERENCES sales(id),
    CONSTRAINT ck_quotes_accepted CHECK ((status = 'accepted') = (sale_id IS NOT NULL))
);
CREATE INDEX idx_quotes_company_created ON quotes (company_id, created_at DESC);
CREATE INDEX idx_quotes_customer ON quotes (company_id, customer_id);

CREATE TABLE quote_items (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL,
    quote_id        BIGINT NOT NULL,
    line_no         INTEGER NOT NULL,
    variant_id      BIGINT NOT NULL REFERENCES product_variants(id),
    product_name    VARCHAR(255) NOT NULL,
    variant_name    VARCHAR(255) NOT NULL,
    sku             VARCHAR(100),
    unit_code       VARCHAR(20) NOT NULL,
    quantity        NUMERIC(19,4) NOT NULL CHECK (quantity > 0),
    unit_price      NUMERIC(19,4) NOT NULL CHECK (unit_price >= 0),
    discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    tax_rate        NUMERIC(9,4) NOT NULL DEFAULT 0,
    tax_code        VARCHAR(10),
    tax_exempt      BOOLEAN NOT NULL DEFAULT FALSE,
    tax_amount      NUMERIC(19,4) NOT NULL DEFAULT 0,
    line_subtotal   NUMERIC(19,4) NOT NULL,
    line_total      NUMERIC(19,4) NOT NULL,
    CONSTRAINT fk_quote_items_quote FOREIGN KEY (company_id, quote_id) REFERENCES quotes(company_id, id) ON DELETE CASCADE,
    CONSTRAINT uq_quote_items_line UNIQUE (quote_id, line_no)
);
