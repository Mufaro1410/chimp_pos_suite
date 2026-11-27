-- ============================================================
-- Stock counts (stock takes). A count records, per product, what was physically counted and what the
-- system held at the moment it was counted. Posting it adjusts stock by the difference
-- (counted − system), applied to the stock as it is when posted, so sales made while the shelves
-- were being counted are not lost. Products that matched are recorded too (variance 0, no movement).
-- A posted count is history: it cannot be changed or deleted.
-- ============================================================

CREATE TABLE stock_count_sequences (
    company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    next_number BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE stock_counts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    count_number BIGINT NOT NULL,
    location_id BIGINT NOT NULL,
    notes TEXT,
    idempotency_key UUID NOT NULL,
    request_fingerprint TEXT NOT NULL,
    counted_by UUID NOT NULL REFERENCES users(id),
    posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_stock_counts_location FOREIGN KEY (location_id, company_id) REFERENCES inventory_locations(id, company_id),
    CONSTRAINT uq_stock_counts_number UNIQUE (company_id, count_number),
    CONSTRAINT uq_stock_counts_idempotency UNIQUE (company_id, idempotency_key),
    CONSTRAINT uq_stock_counts_id_company UNIQUE (id, company_id)
);
CREATE INDEX idx_stock_counts_company_posted ON stock_counts (company_id, posted_at DESC);

CREATE TABLE stock_count_items (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL,
    count_id BIGINT NOT NULL,
    variant_id BIGINT NOT NULL,
    counted_quantity NUMERIC(19,4) NOT NULL,
    -- what the system held when this product was counted
    system_quantity NUMERIC(19,4) NOT NULL,
    variance NUMERIC(19,4) GENERATED ALWAYS AS (counted_quantity - system_quantity) STORED,
    -- stock right after posting
    quantity_after NUMERIC(19,4) NOT NULL,
    -- the product's cost price when the count was posted, to value the variance
    unit_cost NUMERIC(19,4),
    counted_at TIMESTAMPTZ,
    CONSTRAINT fk_stock_count_items_count FOREIGN KEY (count_id, company_id) REFERENCES stock_counts(id, company_id) ON DELETE RESTRICT,
    CONSTRAINT fk_stock_count_items_variant FOREIGN KEY (variant_id, company_id) REFERENCES product_variants(id, company_id),
    CONSTRAINT uq_stock_count_items_variant UNIQUE (count_id, variant_id),
    CONSTRAINT chk_stock_count_items_counted CHECK (counted_quantity >= 0),
    CONSTRAINT chk_stock_count_items_after CHECK (quantity_after >= 0)
);

CREATE FUNCTION stock_counts_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'posted stock counts cannot be changed or deleted' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER trg_stock_counts_final BEFORE UPDATE OR DELETE ON stock_counts
    FOR EACH ROW EXECUTE FUNCTION stock_counts_final();
CREATE TRIGGER trg_stock_count_items_final BEFORE UPDATE OR DELETE ON stock_count_items
    FOR EACH ROW EXECUTE FUNCTION stock_counts_final();
