-- Returns reduce what a customer owes.
--
-- Before this, a customer's balance was: sales − money paid at the till − account receipts − credit
-- notes (± reversals). Returned goods were not counted, so after a return on a sale made on account the
-- customer still "owed" the returned goods' value, and the till offered to refund that value in cash.
--
-- Now, per completed sale with a customer:
--   owed = total − returned value − paid at the till + refunded − allocated receipts − credit notes
-- (refunded: money given back, which the customer then owes again; reversals are netted out).
-- The account balance, the unpaid-sales list, the allocation and credit-note limits all use it.

CREATE VIEW customer_sale_balances AS
SELECT s.company_id, s.id AS sale_id, s.customer_id, s.status, s.total_amount,
       COALESCE(ret.amount, 0) AS returned_amount,
       COALESCE(pay.amount, 0) AS paid_at_sale,
       COALESCE(rf.amount, 0) AS refunded_amount,
       COALESCE(al.amount, 0) - COALESCE(alr.amount, 0) AS allocated_amount,
       COALESCE(cn.amount, 0) - COALESCE(cnr.amount, 0) AS credited_amount,
       s.total_amount - COALESCE(ret.amount, 0) - COALESCE(pay.amount, 0) + COALESCE(rf.amount, 0)
         - (COALESCE(al.amount, 0) - COALESCE(alr.amount, 0))
         - (COALESCE(cn.amount, 0) - COALESCE(cnr.amount, 0)) AS outstanding_amount
FROM sales s
LEFT JOIN LATERAL (SELECT SUM(ri.refundable_amount) amount FROM sale_returns r
                   JOIN sale_return_items ri ON ri.return_id = r.id AND ri.company_id = r.company_id
                   WHERE r.company_id = s.company_id AND r.sale_id = s.id) ret ON TRUE
LEFT JOIN LATERAL (SELECT SUM(p.amount) amount FROM sale_payments p
                   WHERE p.company_id = s.company_id AND p.sale_id = s.id AND p.currency_code = s.currency_code) pay ON TRUE
LEFT JOIN LATERAL (SELECT SUM(f.amount) amount FROM sale_refunds f
                   WHERE f.company_id = s.company_id AND f.sale_id = s.id AND f.void_id IS NULL) rf ON TRUE
LEFT JOIN LATERAL (SELECT SUM(a.amount) amount FROM customer_payment_allocations a
                   WHERE a.company_id = s.company_id AND a.sale_id = s.id) al ON TRUE
LEFT JOIN LATERAL (SELECT SUM(x.amount) amount FROM customer_allocation_reversals x
                   WHERE x.company_id = s.company_id AND x.sale_id = s.id) alr ON TRUE
LEFT JOIN LATERAL (SELECT SUM(n.amount) amount FROM customer_credit_notes n
                   WHERE n.company_id = s.company_id AND n.sale_id = s.id) cn ON TRUE
LEFT JOIN LATERAL (SELECT SUM(x.amount) amount FROM customer_credit_note_reversals x
                   JOIN customer_credit_notes n ON n.id = x.credit_note_id AND n.company_id = x.company_id
                   WHERE n.company_id = s.company_id AND n.sale_id = s.id) cnr ON TRUE
WHERE s.customer_id IS NOT NULL;

CREATE OR REPLACE VIEW customer_account_balances AS
SELECT c.company_id, c.id AS customer_id,
 COALESCE((SELECT SUM(b.total_amount - b.returned_amount - b.paid_at_sale + b.refunded_amount)
           FROM customer_sale_balances b
           WHERE b.company_id = c.company_id AND b.customer_id = c.id AND b.status = 'completed'), 0)
 - COALESCE((SELECT SUM(p.amount) FROM customer_payments p WHERE p.company_id=c.company_id AND p.customer_id=c.id),0)
 - COALESCE((SELECT SUM(n.amount) FROM customer_credit_notes n WHERE n.company_id=c.company_id AND n.customer_id=c.id),0)
 + COALESCE((SELECT SUM(r.amount) FROM customer_payment_reversals r WHERE r.company_id=c.company_id AND r.customer_id=c.id),0)
 + COALESCE((SELECT SUM(r.amount) FROM customer_credit_note_reversals r WHERE r.company_id=c.company_id AND r.customer_id=c.id),0) AS balance,
 co.default_currency AS currency_code
FROM customers c JOIN companies co ON co.id=c.company_id;

-- An account receipt may be allocated to a sale only up to what is still owed on it.
CREATE OR REPLACE FUNCTION enforce_customer_payment_allocation_limits()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    payment_amount NUMERIC(19,4);
    sale_status VARCHAR(20);
    allocated_payment NUMERIC(19,4);
    owed NUMERIC(19,4);
BEGIN
    IF TG_OP = 'UPDATE' AND
       (NEW.company_id, NEW.payment_id, NEW.sale_id, NEW.customer_id, NEW.currency_code)
       IS DISTINCT FROM
       (OLD.company_id, OLD.payment_id, OLD.sale_id, OLD.customer_id, OLD.currency_code) THEN
        RAISE EXCEPTION 'allocation identity is immutable; create a correcting financial event'
            USING ERRCODE = '23514';
    END IF;
    SELECT amount INTO payment_amount FROM customer_payments
      WHERE id=NEW.payment_id AND company_id=NEW.company_id FOR UPDATE;
    SELECT status INTO sale_status FROM sales
      WHERE id=NEW.sale_id AND company_id=NEW.company_id FOR UPDATE;
    IF sale_status IS DISTINCT FROM 'completed' THEN
        RAISE EXCEPTION 'customer allocation target must be a completed sale' USING ERRCODE='23514';
    END IF;
    SELECT COALESCE((SELECT SUM(amount) FROM customer_payment_allocations
                     WHERE payment_id=NEW.payment_id AND company_id=NEW.company_id),0)
         - COALESCE((SELECT SUM(amount) FROM customer_allocation_reversals
                     WHERE payment_id=NEW.payment_id AND company_id=NEW.company_id),0)
      INTO allocated_payment;
    IF allocated_payment + NEW.amount > payment_amount THEN
        RAISE EXCEPTION 'customer payment allocation exceeds payment amount' USING ERRCODE='23514';
    END IF;
    SELECT outstanding_amount INTO owed FROM customer_sale_balances
      WHERE sale_id=NEW.sale_id AND company_id=NEW.company_id;
    IF NEW.amount > COALESCE(owed, 0) THEN
        RAISE EXCEPTION 'customer sale allocation exceeds remaining sale balance' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;

-- A credit note against a sale may be at most what is still owed on it.
CREATE OR REPLACE FUNCTION enforce_customer_credit_note_limit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    sale_status VARCHAR(20);
    owed NUMERIC(19,4);
    current_balance NUMERIC(19,4);
BEGIN
    PERFORM 1 FROM customers WHERE id=NEW.customer_id AND company_id=NEW.company_id FOR UPDATE;
    IF NEW.sale_id IS NOT NULL THEN
        SELECT status INTO sale_status FROM sales
          WHERE id=NEW.sale_id AND company_id=NEW.company_id FOR UPDATE;
        IF sale_status IS DISTINCT FROM 'completed' THEN
            RAISE EXCEPTION 'customer credit note target must be a completed sale' USING ERRCODE='23514';
        END IF;
        SELECT outstanding_amount INTO owed FROM customer_sale_balances
          WHERE sale_id=NEW.sale_id AND company_id=NEW.company_id;
        IF NEW.amount > COALESCE(owed, 0) THEN
            RAISE EXCEPTION 'customer credit note exceeds remaining sale balance' USING ERRCODE='23514';
        END IF;
    ELSE
        -- Serialize account-level credits with checkout and other customer events.
        SELECT balance INTO current_balance FROM customer_account_balances
          WHERE customer_id=NEW.customer_id AND company_id=NEW.company_id;
        IF COALESCE(current_balance,0) < NEW.amount THEN
            RAISE EXCEPTION 'customer credit note exceeds current account balance' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
