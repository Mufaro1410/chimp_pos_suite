-- ============================================================
-- Stock transfers between locations (e.g. storeroom → shop floor, or branch → branch).
--
-- Sending takes the stock out of the source straight away (transfer_out movements); the stock is
-- "in transit" until the destination receives it (transfer_in movements). The receiver records
-- what actually arrived: a shortfall stays recorded on the line (lost or damaged on the way) and
-- is not added anywhere. A transfer still in transit can be cancelled, which puts the stock back
-- at the source. A move within one building can be sent and received in one step.
-- ============================================================

CREATE TABLE stock_transfer_sequences (
    company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    next_number BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE stock_transfers (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    transfer_number BIGINT NOT NULL,
    from_location_id BIGINT NOT NULL,
    to_location_id BIGINT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'in_transit',
    notes TEXT,
    idempotency_key UUID NOT NULL,
    request_fingerprint TEXT NOT NULL,
    sent_by UUID NOT NULL REFERENCES users(id),
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    received_by UUID REFERENCES users(id),
    received_at TIMESTAMPTZ,
    receive_notes TEXT,
    cancelled_by UUID REFERENCES users(id),
    cancelled_at TIMESTAMPTZ,
    cancel_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    version INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT fk_stock_transfers_from FOREIGN KEY (from_location_id, company_id) REFERENCES inventory_locations(id, company_id),
    CONSTRAINT fk_stock_transfers_to FOREIGN KEY (to_location_id, company_id) REFERENCES inventory_locations(id, company_id),
    CONSTRAINT uq_stock_transfers_number UNIQUE (company_id, transfer_number),
    CONSTRAINT uq_stock_transfers_idempotency UNIQUE (company_id, idempotency_key),
    CONSTRAINT uq_stock_transfers_id_company UNIQUE (id, company_id),
    CONSTRAINT chk_stock_transfers_locations CHECK (from_location_id <> to_location_id),
    CONSTRAINT chk_stock_transfers_status CHECK (status IN ('in_transit', 'received', 'cancelled')),
    CONSTRAINT chk_stock_transfers_received CHECK ((status = 'received') = (received_at IS NOT NULL AND received_by IS NOT NULL)),
    CONSTRAINT chk_stock_transfers_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL))
);
CREATE INDEX idx_stock_transfers_company_sent ON stock_transfers (company_id, sent_at DESC);

CREATE TABLE stock_transfer_items (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL,
    transfer_id BIGINT NOT NULL,
    variant_id BIGINT NOT NULL,
    quantity_sent NUMERIC(19,4) NOT NULL,
    quantity_received NUMERIC(19,4),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_stock_transfer_items_transfer FOREIGN KEY (transfer_id, company_id) REFERENCES stock_transfers(id, company_id) ON DELETE RESTRICT,
    CONSTRAINT fk_stock_transfer_items_variant FOREIGN KEY (variant_id, company_id) REFERENCES product_variants(id, company_id),
    CONSTRAINT uq_stock_transfer_items_variant UNIQUE (transfer_id, variant_id),
    CONSTRAINT chk_stock_transfer_items_sent CHECK (quantity_sent > 0),
    CONSTRAINT chk_stock_transfer_items_received CHECK (quantity_received IS NULL OR (quantity_received >= 0 AND quantity_received <= quantity_sent))
);

-- A transfer, once received or cancelled, is history.
CREATE FUNCTION stock_transfers_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'stock transfers cannot be deleted (cancel it instead)' USING ERRCODE = '55000';
    END IF;
    IF OLD.status <> 'in_transit' THEN
        RAISE EXCEPTION 'stock transfer % is % and cannot change', OLD.transfer_number, OLD.status USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER trg_stock_transfers_final BEFORE UPDATE OR DELETE ON stock_transfers
    FOR EACH ROW EXECUTE FUNCTION stock_transfers_final();
