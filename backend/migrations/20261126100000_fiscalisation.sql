-- ============================================================
-- Fiscalisation (ZIMRA FDMS): fiscal device, fiscal days, fiscal receipts,
-- and a local FDMS simulator for demonstrations and training.
-- ============================================================

INSERT INTO permissions (permission_key, resource, action, description) VALUES
    ('fiscal.view', 'fiscal', 'view', 'View fiscalisation status, fiscal days and fiscal receipts'),
    ('fiscal.manage', 'fiscal', 'manage', 'Set up the fiscal device and open or close fiscal days')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_key IN ('fiscal.view', 'fiscal.manage')
WHERE r.is_system_role AND r.role_key IN ('owner', 'admin', 'manager')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- devices
CREATE TABLE fiscal_devices (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    -- simulation: ChimpPOS's own FDMS simulator (receipts are NOT fiscal tax invoices)
    mode VARCHAR(20) NOT NULL,
    device_id INTEGER NOT NULL,
    serial_no VARCHAR(20) NOT NULL,
    model_name VARCHAR(100) NOT NULL,
    model_version VARCHAR(50) NOT NULL,
    private_key_pem TEXT NOT NULL,
    certificate_pem TEXT,
    api_url TEXT NOT NULL,
    qr_url TEXT NOT NULL,
    taxpayer_name VARCHAR(250),
    taxpayer_tin VARCHAR(20),
    vat_number VARCHAR(20),
    branch_name VARCHAR(250),
    branch_address TEXT,
    applicable_taxes JSONB NOT NULL DEFAULT '[]'::jsonb,
    receipt_global_no BIGINT NOT NULL DEFAULT 0,
    last_fiscal_day_no INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    retired_at TIMESTAMPTZ,

    CONSTRAINT uq_fiscal_devices_id_company UNIQUE (id, company_id),
    CONSTRAINT chk_fiscal_devices_mode CHECK (mode IN ('simulation', 'zimra_test', 'zimra_production')),
    CONSTRAINT chk_fiscal_devices_status CHECK (status IN ('active', 'retired')),
    CONSTRAINT chk_fiscal_devices_counters CHECK (receipt_global_no >= 0 AND last_fiscal_day_no >= 0)
);
CREATE UNIQUE INDEX uq_fiscal_devices_active ON fiscal_devices (company_id) WHERE status = 'active';

-- ------------------------------------------------------------------- days
CREATE TABLE fiscal_days (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL,
    device_pk BIGINT NOT NULL,
    fiscal_day_no INTEGER NOT NULL,
    -- open -> closing -> closed (or close_failed, then retried)
    status VARCHAR(20) NOT NULL DEFAULT 'open',
    opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    opened_local TIMESTAMP NOT NULL,
    open_reported BOOLEAN NOT NULL DEFAULT FALSE,
    receipt_counter INTEGER NOT NULL DEFAULT 0,
    last_receipt_hash TEXT,
    last_receipt_local TIMESTAMP,
    close_requested_by UUID,
    closed_at TIMESTAMPTZ,
    counters JSONB,
    close_hash TEXT,
    close_signature TEXT,
    close_error TEXT,

    CONSTRAINT uq_fiscal_days_id_company UNIQUE (id, company_id),
    CONSTRAINT uq_fiscal_days_no UNIQUE (device_pk, fiscal_day_no),
    CONSTRAINT fk_fiscal_days_device FOREIGN KEY (device_pk, company_id) REFERENCES fiscal_devices(id, company_id),
    CONSTRAINT chk_fiscal_days_status CHECK (status IN ('open', 'closing', 'closed', 'close_failed'))
);
CREATE UNIQUE INDEX uq_fiscal_days_one_open ON fiscal_days (device_pk) WHERE status <> 'closed';

-- --------------------------------------------------------------- receipts
CREATE TABLE fiscal_receipts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL,
    device_pk BIGINT NOT NULL,
    fiscal_day_id BIGINT NOT NULL,
    sale_id BIGINT NOT NULL,
    source_type VARCHAR(10) NOT NULL,
    source_id BIGINT NOT NULL,
    receipt_type VARCHAR(20) NOT NULL,
    currency CHAR(3) NOT NULL,
    receipt_counter INTEGER NOT NULL,
    receipt_global_no BIGINT NOT NULL,
    invoice_no VARCHAR(50) NOT NULL,
    receipt_local TIMESTAMP NOT NULL,
    receipt_total NUMERIC(19,2) NOT NULL,
    -- the complete receipt exactly as signed and sent to FDMS
    payload JSONB NOT NULL,
    hash TEXT NOT NULL,
    signature TEXT NOT NULL,
    qr_data CHAR(16) NOT NULL,
    qr_link TEXT NOT NULL,
    -- pending -> submitted, or rejected by FDMS
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    fdms_receipt_id BIGINT,
    server_date TIMESTAMP,
    server_signature JSONB,
    validation_errors JSONB,
    error_message TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    submitted_at TIMESTAMPTZ,

    CONSTRAINT uq_fiscal_receipts_source UNIQUE (company_id, source_type, source_id),
    CONSTRAINT uq_fiscal_receipts_global UNIQUE (device_pk, receipt_global_no),
    CONSTRAINT fk_fiscal_receipts_day FOREIGN KEY (fiscal_day_id, company_id) REFERENCES fiscal_days(id, company_id),
    CONSTRAINT fk_fiscal_receipts_sale FOREIGN KEY (sale_id, company_id) REFERENCES sales(id, company_id),
    CONSTRAINT chk_fiscal_receipts_source CHECK (source_type IN ('sale', 'return', 'void')),
    CONSTRAINT chk_fiscal_receipts_type CHECK (receipt_type IN ('FISCALINVOICE', 'CREDITNOTE', 'DEBITNOTE')),
    CONSTRAINT chk_fiscal_receipts_status CHECK (status IN ('pending', 'submitted', 'rejected'))
);
CREATE INDEX idx_fiscal_receipts_sale ON fiscal_receipts (company_id, sale_id);
CREATE INDEX idx_fiscal_receipts_pending ON fiscal_receipts (device_pk, receipt_global_no) WHERE status = 'pending';
CREATE INDEX idx_fiscal_receipts_day ON fiscal_receipts (fiscal_day_id, receipt_counter);

-- What was signed can never change afterwards.
CREATE FUNCTION prevent_fiscal_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'fiscal receipts cannot be deleted' USING ERRCODE = '23514';
    END IF;
    IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.hash IS DISTINCT FROM OLD.hash
       OR NEW.signature IS DISTINCT FROM OLD.signature OR NEW.receipt_global_no IS DISTINCT FROM OLD.receipt_global_no
       OR NEW.receipt_counter IS DISTINCT FROM OLD.receipt_counter OR NEW.qr_link IS DISTINCT FROM OLD.qr_link THEN
        RAISE EXCEPTION 'signed fiscal receipt data is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER trg_fiscal_receipts_immutable
    BEFORE UPDATE OR DELETE ON fiscal_receipts
    FOR EACH ROW EXECUTE FUNCTION prevent_fiscal_receipt_mutation();

-- ============================================================
-- FDMS simulator state (plays ZIMRA's side; never contacts ZIMRA)
-- ============================================================
CREATE SEQUENCE sim_fdms_device_id START WITH 9000001;

CREATE TABLE sim_fdms_devices (
    device_id INTEGER PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    serial_no VARCHAR(20) NOT NULL,
    public_key_pem TEXT NOT NULL,
    taxpayer_name VARCHAR(250) NOT NULL,
    taxpayer_tin VARCHAR(20) NOT NULL,
    vat_number VARCHAR(20),
    branch_name VARCHAR(250) NOT NULL,
    branch_address TEXT,
    last_day_no INTEGER NOT NULL DEFAULT 0,
    day_status VARCHAR(20) NOT NULL DEFAULT 'FiscalDayClosed',
    day_opened TIMESTAMP,
    last_global_no BIGINT NOT NULL DEFAULT 0,
    day_receipt_counter INTEGER NOT NULL DEFAULT 0,
    last_receipt_hash TEXT,
    last_receipt_date TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sim_fdms_receipts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES sim_fdms_devices(device_id),
    fiscal_day_no INTEGER NOT NULL,
    receipt_type VARCHAR(20) NOT NULL,
    currency CHAR(3) NOT NULL,
    receipt_counter INTEGER NOT NULL,
    receipt_global_no BIGINT NOT NULL,
    receipt_date TIMESTAMP NOT NULL,
    receipt_total NUMERIC(19,2) NOT NULL,
    qr_data CHAR(16) NOT NULL,
    hash TEXT NOT NULL,
    payload JSONB NOT NULL,
    validation_color VARCHAR(10) NOT NULL,
    validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    server_signature TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_sim_receipts_global UNIQUE (device_id, receipt_global_no)
);

CREATE TABLE sim_fdms_days (
    device_id INTEGER NOT NULL REFERENCES sim_fdms_devices(device_id),
    fiscal_day_no INTEGER NOT NULL,
    opened TIMESTAMP NOT NULL,
    status VARCHAR(30) NOT NULL,
    closed_at TIMESTAMPTZ,
    reconciliation VARCHAR(20),
    close_errors JSONB,
    PRIMARY KEY (device_id, fiscal_day_no)
);

-- The simulator's own key, used to counter-sign accepted receipts (like FDMS's server signature).
CREATE TABLE sim_fdms_server (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    private_key_pem TEXT NOT NULL
);
