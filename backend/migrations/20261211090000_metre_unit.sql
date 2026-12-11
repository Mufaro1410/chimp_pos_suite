-- Metre, for goods sold by length (cable, pipe, rope, chain, fabric).
INSERT INTO units_of_measure (code, name, symbol, allows_decimal)
VALUES ('m', 'Metre', 'm', TRUE)
ON CONFLICT (code) DO NOTHING;
