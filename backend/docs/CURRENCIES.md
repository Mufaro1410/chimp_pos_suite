# Selling in two currencies (e.g. USD and ZiG)

The shop's **own currency** (`companies.default_currency`, usually USD) is the base currency. Prices,
customer accounts, suppliers, expenses and reports are kept in it. A shop can also accept other
currencies. In Zimbabwe that means ZiG, ISO code **ZWG**.

## Rules

| | |
|---|---|
| Prices | Kept in the base currency. A sale in ZiG converts each price at the current rate, rounded to the cent (half up): USD 4.50 × 26.75 = ZWG 120.38. |
| Rate | Entered by a manager (`currencies.manage`, held by owner, admin and manager) as ZiG per 1 USD. Rates are history and are never edited: a new rate takes effect immediately for new sales. |
| One currency per sale | A sale is priced, paid, refunded, voided and fiscalised in its own currency. It records the rate it used (`sales.exchange_rate`). |
| Stale rates are refused | The till sends the rate it priced at (`exchange_rate`). If a new rate has been set since, creating, updating or completing the sale returns **409 `EXCHANGE_RATE_CHANGED`**. The till then re-prices and asks again, so a customer is never charged at an old rate by accident. |
| Accounts | Sales on account are in the base currency only (**400 `CREDIT_CURRENCY`**). The database foreign keys keep allocations in the account's currency. |
| Tills | Each till counts cash per currency: an opening float, expected cash and count for each currency. Closing requires a count for every currency the till held (**400 `CURRENCY_COUNT_REQUIRED`**). Cash in and out can be in either currency. |
| Fiscal receipts | Issued in the sale's currency. ZIMRA's day counters are kept per currency. |
| Reports | Sales, product, category, profit, returns and dashboard totals are converted to the base currency at each sale's own rate. The payment-method report and the dashboard also show amounts in each currency. |
| VAT | Accounted for in the currency of the sale or purchase. The VAT report (`/reports/tax/vat`) gives the base currency at the top level, plus `other_currencies_vat` with a full section for each other currency used. |

Offline (sync) sales are always in the base currency.

## API

| Method & path | Permission | Purpose |
|---|---|---|
| `GET /currencies` | `products.view` | Base currency and accepted currencies, each with its current rate |
| `POST /currencies` | `currencies.manage` | `{currency_code, rate?}`: accept a currency (optionally with its first rate) |
| `PUT /currencies/{code}` | `currencies.manage` | `{is_active}`: stop or resume accepting it |
| `GET /currencies/{code}/rates` | `products.view` | Rate history (who set each rate, and when) |
| `POST /currencies/{code}/rates` | `currencies.manage` | `{rate, notes?}`: set a new rate (more than 0, at most 6 decimals) |

Sales accept `currency_code` and `exchange_rate` on create and update:
* `POST /sales`
* `PUT /sales/{id}`

Cash sessions accept per-currency amounts:
* `POST /cash-registers/{id}/sessions` takes `currency_floats: [{currency_code, amount}]`.
* `POST /cash-sessions/{id}/close` takes `currency_counts: [{currency_code, amount}]`.
* `POST /cash-sessions/{id}/movements` takes `currency_code`.

`GET /cash-sessions/{id}/summary` returns the usual base-currency figures, plus `currencies` with the same
figures for each other currency.

## Database

Migration `20261126140000_currencies` adds:
* `company_currencies`;
* `exchange_rates` (append-only);
* `sales.exchange_rate`;
* `cash_movements.currency_code`;
* `cash_session_currencies`.

The existing sales currency foreign key now points at `company_currencies` instead of the shop's default
currency.
