-- What is still owed on each supplier invoice, with reversed payment allocations and reversed
-- credit notes put back (the same rule the database limit triggers already use). Supplier
-- screens and checks read it, so an invoice whose payment was reversed shows as unpaid again
-- and can be paid again. Mirrors customer_sale_balances.
CREATE VIEW supplier_invoice_balances AS
SELECT i.company_id,
       i.id AS invoice_id,
       i.supplier_id,
       i.status,
       i.total_amount,
       COALESCE(al.amount, 0) - COALESCE(alr.amount, 0) AS allocated_amount,
       COALESCE(cn.amount, 0) - COALESCE(cnr.amount, 0) AS credited_amount,
       i.total_amount - (COALESCE(al.amount, 0) - COALESCE(alr.amount, 0)) - (COALESCE(cn.amount, 0) - COALESCE(cnr.amount, 0)) AS outstanding_amount
  FROM supplier_invoices i
  LEFT JOIN LATERAL (SELECT SUM(a.amount) amount FROM supplier_payment_allocations a
                      WHERE a.company_id = i.company_id AND a.invoice_id = i.id) al ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(x.amount) amount FROM supplier_allocation_reversals x
                      WHERE x.company_id = i.company_id AND x.invoice_id = i.id) alr ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(n.amount) amount FROM supplier_credit_notes n
                      WHERE n.company_id = i.company_id AND n.invoice_id = i.id) cn ON TRUE
  LEFT JOIN LATERAL (SELECT SUM(x.amount) amount FROM supplier_credit_note_reversals x
                      JOIN supplier_credit_notes n ON n.id = x.credit_note_id AND n.company_id = x.company_id
                      WHERE n.company_id = i.company_id AND n.invoice_id = i.id) cnr ON TRUE;
