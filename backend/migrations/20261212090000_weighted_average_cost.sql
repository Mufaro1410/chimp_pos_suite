-- Weighted average cost.
--
-- A variant's cost_price is the average cost of the units on hand (all branches together):
-- each delivery, and each customer return or void that puts goods back on the shelf, blends in
-- at its own unit cost:   new = (on hand before × old cost + quantity in × unit cost) / on hand after.
-- With nothing (or less than nothing) on hand before, or no cost yet, the new cost is the unit cost.
-- Stock counts, adjustments and transfers move quantities at the current average and do not change it.
-- Every change of cost_price is kept in cost_changes, with why it changed.

CREATE TABLE cost_changes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    variant_id BIGINT NOT NULL,
    old_cost NUMERIC(19,4),
    new_cost NUMERIC(19,4),
    reason TEXT NOT NULL CHECK (reason IN ('delivery', 'customer_return', 'sale_void', 'manual', 'import', 'new_product')),
    -- deliveries and returns: how much came in and at what unit cost
    quantity NUMERIC(19,4),
    unit_cost NUMERIC(19,4),
    on_hand_before NUMERIC(19,4),
    reference_type TEXT,
    reference_id TEXT,
    note TEXT,
    changed_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_cost_changes_variant FOREIGN KEY (variant_id, company_id)
        REFERENCES product_variants(id, company_id) ON DELETE CASCADE
);
CREATE INDEX idx_cost_changes_variant ON cost_changes (company_id, variant_id, created_at DESC);
CREATE INDEX idx_cost_changes_recent ON cost_changes (company_id, created_at DESC);

-- Blend goods that have just been added to stock into the average. Call it after stock_balances
-- already includes them. Returns the new cost (NULL when nothing was done).
CREATE OR REPLACE FUNCTION blend_variant_cost(
    p_company UUID, p_variant BIGINT, p_quantity NUMERIC, p_unit_cost NUMERIC,
    p_reason TEXT, p_reference_type TEXT, p_reference_id TEXT, p_actor UUID
) RETURNS NUMERIC LANGUAGE plpgsql AS $$
DECLARE
    v_old NUMERIC;
    v_after NUMERIC;
    v_before NUMERIC;
    v_new NUMERIC;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 OR p_unit_cost IS NULL OR p_unit_cost < 0 THEN
        RETURN NULL;
    END IF;
    SELECT cost_price INTO v_old FROM product_variants
    WHERE id = p_variant AND company_id = p_company FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT COALESCE(SUM(quantity_on_hand), 0) INTO v_after FROM stock_balances
    WHERE company_id = p_company AND variant_id = p_variant;
    v_before := v_after - p_quantity;
    IF v_old IS NULL OR v_before <= 0 OR v_after <= 0 THEN
        v_new := ROUND(p_unit_cost, 4);
    ELSE
        v_new := ROUND((v_before * v_old + p_quantity * p_unit_cost) / v_after, 4);
    END IF;

    INSERT INTO cost_changes (company_id, variant_id, old_cost, new_cost, reason, quantity, unit_cost,
                              on_hand_before, reference_type, reference_id, changed_by)
    VALUES (p_company, p_variant, v_old, v_new, p_reason, p_quantity, p_unit_cost,
            v_before, p_reference_type, p_reference_id, p_actor);

    IF v_new IS DISTINCT FROM v_old THEN
        -- logged above: tell the trigger below not to log it again as a manual change
        PERFORM set_config('chimppos.cost_logged', 'yes', true);
        UPDATE product_variants SET cost_price = v_new, updated_at = NOW(), version = version + 1
        WHERE id = p_variant AND company_id = p_company;
        PERFORM set_config('chimppos.cost_logged', '', true);
    END IF;
    RETURN v_new;
END;
$$;

-- Any other change of cost_price (editing a product, an import) is logged here.
-- chimppos.cost_reason / chimppos.cost_note / chimppos.actor may be set for the transaction.
CREATE OR REPLACE FUNCTION log_variant_cost_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_reason TEXT := NULLIF(current_setting('chimppos.cost_reason', true), '');
    v_actor TEXT := NULLIF(current_setting('chimppos.actor', true), '');
BEGIN
    IF COALESCE(current_setting('chimppos.cost_logged', true), '') = 'yes' THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.cost_price IS NULL THEN RETURN NEW; END IF;
        v_reason := COALESCE(v_reason, 'new_product');
    ELSIF NEW.cost_price IS NOT DISTINCT FROM OLD.cost_price THEN
        RETURN NEW;
    END IF;
    INSERT INTO cost_changes (company_id, variant_id, old_cost, new_cost, reason, note, changed_by)
    VALUES (NEW.company_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.cost_price END, NEW.cost_price,
            COALESCE(v_reason, 'manual'), NULLIF(current_setting('chimppos.cost_note', true), ''),
            v_actor::uuid);
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_variant_cost_log
    AFTER INSERT OR UPDATE OF cost_price ON product_variants
    FOR EACH ROW EXECUTE FUNCTION log_variant_cost_change();
