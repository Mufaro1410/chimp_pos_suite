-- Sale line amounts are whole cents from now on: quantity x price is rounded to the cent
-- (half away from zero, like ROUND), so weighed goods (0.75 kg x 1.10 = 0.825) never produce
-- totals with fractions of a cent. Lines written before this change kept 4 decimals and stay valid.
ALTER TABLE sale_items DROP CONSTRAINT chk_sale_item_subtotal;
ALTER TABLE sale_items ADD CONSTRAINT chk_sale_item_subtotal CHECK (
    line_subtotal = ROUND(quantity * unit_price, 2)
    OR line_subtotal = ROUND(quantity * unit_price, 4)
);
