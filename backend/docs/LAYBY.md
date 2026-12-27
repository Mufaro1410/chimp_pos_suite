# Lay-by

A customer chooses goods, pays a deposit and pays the rest over time. The goods are put aside until they are paid off.

## How it works

1. **Open (at the till).** Add the items and the customer, then press **Lay-by**.
   - The customer must be on the shop's customer list. Their phone number prints on the slip.
   - The deposit must be at least the shop's minimum (default **10%** of the total).
   - The last day to pay defaults to today plus the shop's term (default **90 days**). It can be changed, or set to no time limit.
   - The goods **leave stock at once** (stock movement `layby`), so counts match the shelf.
   - Prices follow the till's rules: a price below the selling price, or a discount, needs `sales.discount`.
   - VAT is worked out as for a sale.
2. **Pay.** Payments come in by cash (into the open till's shift), card, mobile money, bank transfer or other. A payment can never be more than what is still owed. Every payment gives a slip showing what is still to pay.
3. **Collect.** When it is fully paid, **Hand over the goods**:
   - The lay-by becomes an ordinary **completed sale**, with its fiscal receipt issued at that moment.
   - The sale is paid by the payment method **`layby`**, so the money is not counted twice: the cash was counted in the tills as it came in.
   - No stock moves at collection.
   - Returns, refunds and voids then work as for any sale.
4. **Cancel.** This needs `sales.refund`. **Everything paid is refunded**, by one method that you choose. The goods go back on stock (stock movement `layby_cancel`).

Lay-bys are in the shop's own currency and need a connection: there are no offline lay-bys. They are in the desktop and web apps only.

## Where it shows

- **Lay-bys page:**
  - lists: open, overdue, collected and cancelled;
  - totals: open lay-bys, money held for customers, and what is still to come.
- **Cash registers:**
  - "Lay-by payments" and "Lay-by refunds" are part of the expected cash.
  - The phone's shift screen shows them too.
- **Reports → Cash:** money in and out by method has a "Lay-bys" column.
- **Settings → Lay-by:** the minimum deposit (%) and the days to pay. Changing them needs `settings.manage`.

## VAT note

The tax invoice is issued when the goods are collected, not when deposits are paid. Check with the shop's accountant that this is the treatment they want for lay-by deposits.

## API

| Call | Permission | Does |
|---|---|---|
| `GET /laybys?status=open\|overdue\|completed\|cancelled&search=` | `sales.view` | list |
| `GET /laybys/totals` · `GET /laybys/{id}` | `sales.view` | totals, one lay-by with its items and payments |
| `POST /laybys` | `sales.create` | open: `location_id, customer_id, items[], due_date? \| no_due_date, notes?, deposit{payment_method, amount, tendered_amount?, reference?, register_id?, idempotency_key}` |
| `POST /laybys/{id}/payments` | `sales.create` | pay (same fields as the deposit) |
| `POST /laybys/{id}/collect` | `sales.create` | `{expected_version}`; returns `{layby, sale}` |
| `POST /laybys/{id}/cancel` | `sales.refund` | `{expected_version, reason, refund_method, reference?, register_id?, idempotency_key}` |
| `GET/PUT /shop/layby` | `settings.view` / `settings.manage` | `{min_deposit_percent, term_days}`; `term_days` 0 = no limit |

Opening, paying and cancelling can safely be sent twice with the same `idempotency_key`.

Tests: `scripts/layby_test.py` (also in `run_all_tests.sh`) and `desktop/e2e/laybys.mjs`.
