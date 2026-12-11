-- Close each branch's fiscal day by itself at a set time (shop time). On by default at 23:30;
-- a branch that trades late can switch it off or choose another time. A day already closed by
-- hand is left alone.
ALTER TABLE inventory_locations
    ADD COLUMN fiscal_auto_close BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN fiscal_close_time TIME NOT NULL DEFAULT '23:30';

ALTER TABLE fiscal_days
    ADD COLUMN closed_automatically BOOLEAN NOT NULL DEFAULT FALSE;
