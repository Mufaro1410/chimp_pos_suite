-- A void clears sales.completed_at (the sale's status becomes 'cancelled'), which lost the
-- time the sale was originally made. Reports that count documents by period (the VAT return)
-- need it: the sale belongs to the period it was made in, the void to the period it was made in.
ALTER TABLE sale_voids ADD COLUMN sale_completed_at TIMESTAMPTZ;

-- Existing voids: the sale was paid at checkout, so its first payment marks when it was made
-- (falling back to the void's own time for a sale with no payment, e.g. fully on account).
ALTER TABLE sale_voids DISABLE TRIGGER USER;
UPDATE sale_voids v SET sale_completed_at = COALESCE(
    (SELECT MIN(p.created_at) FROM sale_payments p WHERE p.sale_id = v.sale_id AND p.company_id = v.company_id),
    v.created_at);
ALTER TABLE sale_voids ENABLE TRIGGER USER;

ALTER TABLE sale_voids ALTER COLUMN sale_completed_at SET NOT NULL;
