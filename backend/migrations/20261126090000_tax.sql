-- ============================================================
-- VAT: company tax identity, tax categories, product tax, and
-- tax-inclusive or tax-exclusive pricing on sales.
--
-- Zimbabwe (2026): standard VAT 15.5%, zero-rated 0%, exempt.
-- Codes A/B/C follow common FDMS practice and are printed on receipt lines.
-- ============================================================

-- 1. Company tax identity and pricing mode -------------------------------
ALTER TABLE companies
    ADD COLUMN vat_registered BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN tin VARCHAR(20),
    ADD COLUMN vat_number VARCHAR(20),
    -- Shelf prices already include VAT (normal for retail in Zimbabwe).
    ADD COLUMN prices_include_tax BOOLEAN NOT NULL DEFAULT TRUE,
    ADD CONSTRAINT chk_companies_tin CHECK (tin IS NULL OR tin ~ '^[0-9]{10}$'),
    ADD CONSTRAINT chk_companies_vat_number CHECK (vat_number IS NULL OR vat_number ~ '^[0-9]{9}$');

-- 2. Tax categories -------------------------------------------------------
CREATE TABLE tax_rates (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    code VARCHAR(3) NOT NULL,
    name VARCHAR(50) NOT NULL,
    -- NULL = exempt (no VAT, and not a 0% rate).
    percent NUMERIC(5,2),
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_tax_rates_id_company UNIQUE (id, company_id),
    CONSTRAINT uq_tax_rates_code UNIQUE (company_id, code),
    CONSTRAINT chk_tax_rates_code CHECK (code ~ '^[A-Z0-9]{1,3}$'),
    CONSTRAINT chk_tax_rates_name CHECK (length(btrim(name)) > 0),
    CONSTRAINT chk_tax_rates_percent CHECK (percent IS NULL OR (percent >= 0 AND percent <= 100)),
    CONSTRAINT chk_tax_rates_default_active CHECK (NOT is_default OR is_active),
    CONSTRAINT chk_tax_rates_version CHECK (version > 0)
);

CREATE UNIQUE INDEX uq_tax_rates_one_default ON tax_rates (company_id) WHERE is_default;

INSERT INTO tax_rates (company_id, code, name, percent, is_default)
SELECT c.id, v.code, v.name, v.percent, v.is_default
FROM companies c
CROSS JOIN (VALUES
    ('A', 'Standard rated VAT', 15.50::NUMERIC(5,2), TRUE),
    ('B', 'Zero rated', 0.00::NUMERIC(5,2), FALSE),
    ('C', 'Exempt', NULL::NUMERIC(5,2), FALSE)
) AS v(code, name, percent, is_default)
ON CONFLICT DO NOTHING;

-- 3. Product tax category (NULL = the company's default category) ---------
ALTER TABLE product_variants
    ADD COLUMN tax_rate_id BIGINT,
    ADD CONSTRAINT fk_product_variants_tax_rate
        FOREIGN KEY (tax_rate_id, company_id) REFERENCES tax_rates(id, company_id) ON DELETE RESTRICT;

-- 4. Sales: snapshot of the tax applied, inclusive or exclusive ----------
ALTER TABLE sale_items
    ADD COLUMN tax_code VARCHAR(3),
    ADD COLUMN tax_exempt BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN tax_inclusive BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE sales ADD COLUMN tax_inclusive BOOLEAN NOT NULL DEFAULT FALSE;

-- With tax-inclusive prices the VAT is already inside the line amount.
ALTER TABLE sale_items DROP CONSTRAINT chk_sale_item_total;
ALTER TABLE sale_items ADD CONSTRAINT chk_sale_item_total CHECK (
    line_total = line_subtotal - discount_amount + CASE WHEN tax_inclusive THEN 0 ELSE tax_amount END
);
ALTER TABLE sale_items ADD CONSTRAINT chk_sale_item_exempt CHECK (NOT tax_exempt OR (tax_rate = 0 AND tax_amount = 0));

ALTER TABLE sales DROP CONSTRAINT chk_sales_total;
ALTER TABLE sales ADD CONSTRAINT chk_sales_total CHECK (
    total_amount = subtotal - discount_total + CASE WHEN tax_inclusive THEN 0 ELSE tax_total END
);
