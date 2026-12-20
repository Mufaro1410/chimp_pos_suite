-- Two payment methods that do not go through a till: cash_office (cash paid from or into the
-- office / safe) and bank_transfer (EFT, RTGS). For customer payments received, supplier
-- payments, their reversals and expenses. Sales and refunds at the till are unchanged.
-- "cash" still means till cash and still needs an open cash session.
ALTER TABLE customer_payments DROP CONSTRAINT customer_payments_payment_method_check;
ALTER TABLE customer_payments ADD CONSTRAINT customer_payments_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer', 'cash_office', 'other'));
ALTER TABLE supplier_payments DROP CONSTRAINT supplier_payments_payment_method_check;
ALTER TABLE supplier_payments ADD CONSTRAINT supplier_payments_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer', 'cash_office', 'other'));
ALTER TABLE customer_payment_reversals DROP CONSTRAINT customer_payment_reversals_payment_method_check;
ALTER TABLE customer_payment_reversals ADD CONSTRAINT customer_payment_reversals_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer', 'cash_office', 'other'));
ALTER TABLE supplier_payment_reversals DROP CONSTRAINT supplier_payment_reversals_payment_method_check;
ALTER TABLE supplier_payment_reversals ADD CONSTRAINT supplier_payment_reversals_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer', 'cash_office', 'other'));
ALTER TABLE expenses DROP CONSTRAINT chk_expenses_method;
ALTER TABLE expenses ADD CONSTRAINT chk_expenses_method
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer', 'cash_office', 'other'));
