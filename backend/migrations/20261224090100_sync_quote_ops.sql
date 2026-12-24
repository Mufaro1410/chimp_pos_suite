-- The sync journal accepts quotes made offline (operation quote.create).
ALTER TABLE sync_operations DROP CONSTRAINT chk_sync_operations_type;
ALTER TABLE sync_operations ADD CONSTRAINT chk_sync_operations_type
    CHECK (op_type IN ('sale.checkout', 'expense.create', 'stock.adjust', 'customer.payment', 'cash.movement', 'quote.create'));
