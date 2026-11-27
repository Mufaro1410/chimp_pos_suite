-- A reorder level per product variant: at or below it (all locations together) the product shows as
-- low on stock in alerts and reports. NULL = no reorder level (never "low", only "out").
ALTER TABLE product_variants ADD COLUMN reorder_level NUMERIC(19,4);
ALTER TABLE product_variants ADD CONSTRAINT chk_product_variants_reorder_level
    CHECK (reorder_level IS NULL OR reorder_level >= 0);
