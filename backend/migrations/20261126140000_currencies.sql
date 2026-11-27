-- ============================================================
-- Selling in more than one currency (e.g. USD and ZiG).
--
-- * The shop's default currency is its base currency: prices, customer accounts, suppliers,
--   expenses and reports are in it.
-- * Extra currencies are listed in company_currencies, with exchange rates entered by a manager
--   (units of that currency per 1 unit of the base currency).
-- * A sale is in one currency. A sale in another currency converts each price at the rate of
--   the moment and records that rate (sales.exchange_rate); it is paid, refunded and
--   fiscalised in its own currency. Customer accounts stay in the base currency (the existing
--   foreign keys already keep allocations in the account's currency).
-- * Each till counts cash per currency: the session's own columns are the base currency, and
--   cash_session_currencies holds the float, expected cash and count of every other currency.
-- ============================================================

INSERT INTO permissions (permission_key, resource, action, description) VALUES
    ('currencies.manage', 'currencies', 'manage', 'Accept other currencies and set exchange rates')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_key = 'currencies.manage'
WHERE r.is_system_role AND r.role_key IN ('owner', 'admin', 'manager')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------- currencies
CREATE TABLE company_currencies (
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    currency_code CHAR(3) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_id, currency_code),
    CONSTRAINT chk_company_currencies_code CHECK (currency_code ~ '^[A-Z]{3}$')
);

-- The base currency is always listed (and always active).
INSERT INTO company_currencies (company_id, currency_code) SELECT id, default_currency FROM companies;

CREATE FUNCTION company_currencies_base_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO company_currencies (company_id, currency_code, is_active)
    VALUES (NEW.id, NEW.default_currency, TRUE)
    ON CONFLICT (company_id, currency_code) DO UPDATE SET is_active = TRUE, updated_at = NOW();
    RETURN NEW;
END $$;
CREATE TRIGGER trg_companies_base_currency AFTER INSERT OR UPDATE OF default_currency ON companies
    FOR EACH ROW EXECUTE FUNCTION company_currencies_base_row();

-- ------------------------------------------------------- exchange rates
CREATE TABLE exchange_rates (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL,
    currency_code CHAR(3) NOT NULL,
    -- units of currency_code per 1 unit of the base currency (e.g. 26.75 ZWG per USD)
    rate NUMERIC(19,6) NOT NULL,
    effective_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    notes TEXT,
    created_by UUID NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_exchange_rates_currency FOREIGN KEY (company_id, currency_code)
        REFERENCES company_currencies(company_id, currency_code) ON DELETE RESTRICT,
    CONSTRAINT chk_exchange_rates_rate CHECK (rate > 0 AND rate < 1000000)
);
CREATE INDEX idx_exchange_rates_current ON exchange_rates (company_id, currency_code, effective_at DESC, id DESC);

-- Rates are history: never changed or removed, a new rate is added instead.
CREATE FUNCTION exchange_rates_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'exchange rates are append-only' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER trg_exchange_rates_append_only BEFORE UPDATE OR DELETE ON exchange_rates
    FOR EACH ROW EXECUTE FUNCTION exchange_rates_append_only();

-- --------------------------------------------------------------- sales
ALTER TABLE sales DROP CONSTRAINT fk_sales_company_currency;
ALTER TABLE sales ADD CONSTRAINT fk_sales_company_currency FOREIGN KEY (company_id, currency_code)
    REFERENCES company_currencies(company_id, currency_code) ON UPDATE RESTRICT ON DELETE RESTRICT;
-- units of the sale's currency per 1 unit of the base currency (1 for base-currency sales)
ALTER TABLE sales ADD COLUMN exchange_rate NUMERIC(19,6) NOT NULL DEFAULT 1;
ALTER TABLE sales ADD CONSTRAINT chk_sales_exchange_rate CHECK (exchange_rate > 0);

-- --------------------------------------------------------- cash per currency
ALTER TABLE cash_movements ADD COLUMN currency_code CHAR(3);
ALTER TABLE cash_movements DISABLE TRIGGER USER;
UPDATE cash_movements m SET currency_code = c.default_currency FROM companies c WHERE c.id = m.company_id;
ALTER TABLE cash_movements ENABLE TRIGGER USER;
ALTER TABLE cash_movements ALTER COLUMN currency_code SET NOT NULL;
ALTER TABLE cash_movements ADD CONSTRAINT chk_cash_movements_currency CHECK (currency_code ~ '^[A-Z]{3}$');

-- Movements written without a currency (expenses, older clients) are in the base currency.
CREATE FUNCTION cash_movements_default_currency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.currency_code IS NULL THEN
        SELECT default_currency INTO NEW.currency_code FROM companies WHERE id = NEW.company_id;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER trg_cash_movements_default_currency BEFORE INSERT ON cash_movements
    FOR EACH ROW EXECUTE FUNCTION cash_movements_default_currency();

CREATE TABLE cash_session_currencies (
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    session_id BIGINT NOT NULL REFERENCES cash_register_sessions(id) ON DELETE RESTRICT,
    currency_code CHAR(3) NOT NULL,
    opening_float NUMERIC(19,4) NOT NULL DEFAULT 0,
    expected_cash NUMERIC(19,4),
    closing_cash_count NUMERIC(19,4),
    cash_variance NUMERIC(19,4),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (session_id, currency_code),
    CONSTRAINT fk_cash_session_currencies_currency FOREIGN KEY (company_id, currency_code)
        REFERENCES company_currencies(company_id, currency_code) ON DELETE RESTRICT,
    CONSTRAINT chk_cash_session_currencies_float CHECK (opening_float >= 0),
    CONSTRAINT chk_cash_session_currencies_count CHECK (closing_cash_count IS NULL OR closing_cash_count >= 0)
);
