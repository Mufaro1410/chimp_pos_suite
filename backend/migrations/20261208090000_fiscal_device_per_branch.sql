-- One fiscal device per branch (location) instead of one per shop.
--
-- ZIMRA registers a fiscal device per branch, and the branch's name and address are printed on
-- every fiscal receipt. A sale is now signed by the active device of the location it was made at;
-- returns and voids by the device of the original sale's location.

ALTER TABLE fiscal_devices ADD COLUMN location_id BIGINT;

-- Existing devices belong to the branch that made most of their receipts, else the shop's default
-- location, else its first location.
UPDATE fiscal_devices d SET location_id = COALESCE(
    (SELECT s.location_id FROM fiscal_receipts r JOIN sales s ON s.id = r.sale_id AND s.company_id = r.company_id
      WHERE r.device_pk = d.id GROUP BY s.location_id ORDER BY COUNT(*) DESC, s.location_id LIMIT 1),
    (SELECT l.id FROM inventory_locations l WHERE l.company_id = d.company_id
      ORDER BY l.is_default DESC, l.is_active DESC, l.id LIMIT 1)
);

-- A shop with a device but no location at all cannot exist (devices need a VAT-registered shop,
-- and every shop gets a location at registration), so NOT NULL is safe.
ALTER TABLE fiscal_devices ALTER COLUMN location_id SET NOT NULL;
ALTER TABLE fiscal_devices ADD CONSTRAINT fk_fiscal_devices_location
    FOREIGN KEY (location_id, company_id) REFERENCES inventory_locations (id, company_id) ON DELETE RESTRICT;

DROP INDEX uq_fiscal_devices_active;
CREATE UNIQUE INDEX uq_fiscal_devices_active ON fiscal_devices (company_id, location_id) WHERE status = 'active';
CREATE INDEX idx_fiscal_devices_location ON fiscal_devices (company_id, location_id);
