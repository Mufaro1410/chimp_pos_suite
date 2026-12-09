-- Why does a customer's "Owes you" differ from the total of their unpaid sales?
-- Usage:  psql "$DATABASE_URL" -v name="'Customer name'" -f check-customer-balance.sql
-- Read-only: it changes nothing.

WITH c AS (
  SELECT id, company_id, name FROM customers WHERE name ILIKE '%' || :name || '%'
)
SELECT c.name,
  b.balance                                                     AS owes_you_on_screen,
  (SELECT COALESCE(SUM(outstanding_amount),0) FROM customer_sale_balances s
    WHERE s.customer_id = c.id AND s.company_id = c.company_id
      AND s.status = 'completed' AND s.outstanding_amount > 0)  AS unpaid_sales_total,
  (SELECT COALESCE(SUM(p.amount
            - COALESCE((SELECT SUM(r.amount) FROM customer_payment_reversals r WHERE r.payment_id = p.id),0)
            - COALESCE((SELECT SUM(a.amount) FROM customer_payment_allocations a WHERE a.payment_id = p.id),0)
            + COALESCE((SELECT SUM(x.amount) FROM customer_allocation_reversals x WHERE x.payment_id = p.id),0)),0)
     FROM customer_payments p WHERE p.customer_id = c.id AND p.company_id = c.company_id) AS payments_not_applied_to_a_sale,
  (SELECT COALESCE(SUM(n.amount
            - COALESCE((SELECT SUM(r.amount) FROM customer_credit_note_reversals r WHERE r.credit_note_id = n.id),0)),0)
     FROM customer_credit_notes n WHERE n.customer_id = c.id AND n.company_id = c.company_id
       AND n.sale_id IS NULL)                                   AS credit_notes_not_on_a_sale,
  (SELECT COALESCE(SUM(-outstanding_amount),0) FROM customer_sale_balances s
    WHERE s.customer_id = c.id AND s.company_id = c.company_id
      AND s.status = 'completed' AND s.outstanding_amount < 0)  AS returns_not_yet_refunded
FROM c JOIN customer_account_balances b ON b.customer_id = c.id AND b.company_id = c.company_id;

-- The payments behind "payments_not_applied_to_a_sale":
SELECT p.payment_number, p.received_at::date AS date, p.amount, p.payment_method, p.reference,
  p.amount
   - COALESCE((SELECT SUM(r.amount) FROM customer_payment_reversals r WHERE r.payment_id = p.id),0)
   - COALESCE((SELECT SUM(a.amount) FROM customer_payment_allocations a WHERE a.payment_id = p.id),0)
   + COALESCE((SELECT SUM(x.amount) FROM customer_allocation_reversals x WHERE x.payment_id = p.id),0) AS not_applied
FROM customer_payments p JOIN customers c ON c.id = p.customer_id AND c.company_id = p.company_id
WHERE c.name ILIKE '%' || :name || '%'
ORDER BY p.received_at;
