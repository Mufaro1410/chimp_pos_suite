# ChimpPOS client integration guide (web, desktop, mobile)

Base URL `…/api/v1`. All bodies are JSON. Money and quantities are **strings** (`"12.5000"`) – never parse them as floats.

Every error has the same shape:
```json
{ "error": { "code": "INSUFFICIENT_STOCK", "message": "…" } }
```
Branch on `code`, never on `message`. Every response carries `x-request-id`; log it and quote it in bug reports.

---
## 1. Authentication & sessions

| Call | Purpose |
|---|---|
| `POST /auth/register` | Create company + owner (public) |
| `POST /auth/login` `{company_id, username, password, device_label?}` | → `access_token`, `refresh_token`, `expires_in` (s), `refresh_expires_in` (s), `must_change_password`, `user` |
| `POST /auth/refresh` `{refresh_token, device_label?}` | Rotate: returns a **new** access + refresh token |
| `POST /auth/logout` `{refresh_token}` | End this device's session (always 204) |
| `POST /auth/logout-all` | End every session of the user, kills access tokens immediately |
| `GET  /auth/me` | `user_id, name, username, roles[], permissions[], must_change_password` – use `permissions` to show/hide UI |
| `POST /auth/change-password` `{current_password,new_password}` | Returns a fresh token pair; all *other* devices are signed out |
| `POST /auth/forgot-password` `{company_id, identifier}` → 202 always | Starts self-service reset (see note) |
| `POST /auth/reset-password` `{token,new_password}` → 204 | Completes it |
| `POST /users/{id}/reset-password` `{new_password, require_change=true}` → 204 | Manager/admin sets a temporary password (`users.manage`) |

**Client rules**
1. Keep the **refresh token in secure storage** (Keychain / Keystore / Tauri stronghold; never localStorage). Keep the access token in memory.
2. Refresh when ~80 % of `expires_in` has passed or on any `401`. Do it **single-flight** (one refresh at a time per device) and **persist the new refresh token before anything else** – the old one is dead after the grace window (30 s).
3. `401 INVALID_REFRESH_TOKEN` ⇒ the session is over: show the login screen. (It also happens if a refresh token is replayed – that revokes the whole session on purpose.)
4. `must_change_password = true` (after an admin reset) ⇒ send the user to *change password*. Until then every other call returns `403 PASSWORD_CHANGE_REQUIRED`.
5. `429 ACCOUNT_LOCKED` (5 wrong passwords → 15 min) and `429 RATE_LIMITED` (+ `Retry-After` header): show the wait, do not retry in a loop.
6. Passwords: 15–128 characters, not equal to the username. Show the rule; the server returns `WEAK_PASSWORD`.
7. Company lookup: login needs the company UUID – store it on the device after first sign-in (or add a company-code lookup later).

*Self-service reset*: the token is only delivered by the server log in development (`PASSWORD_RESET_DELIVERY=log`). **Email/SMS delivery is not wired up**; until it is, shops reset passwords through a manager (`/users/{id}/reset-password`) or the operator CLI (`chimpPOS_backend reset-password <company_id> <username>`).

---
## 2. Offline operation

Design: the device keeps a **local copy** of the catalogue (pull) and an **outbox** of operations made while offline (push). Everything is idempotent, so retrying is always safe.

### 2.1 First start / new device
```
GET /sync/bootstrap  →  { server_time, company{…}, units[], permissions[], entities[], operation_types[], max_operations_per_push }
for entity in [locations, categories, products, variants, stock, customers, registers]:
    cursor = null
    loop:
        GET /sync/pull/{entity}?limit=1000&cursor={cursor}
        upsert page.items into the local DB
        cursor = page.next_cursor
        until page.has_more == false
    save cursor for the entity
```
Items are keyed by `id` (stock by `(location_id, variant_id)`). `variants` hold prices (`selling_price`), `products` the name/category, `stock` the on-hand quantity. Rows with `is_active=false` are deactivations: keep them locally but hide them (there are no hard deletes).

### 2.2 Staying up to date
Repeat the same pull with the **saved cursor** every 30–60 s while online, on app focus, and right after a successful push. The feed deliberately re-sends rows from the last ~60 s (so a late-committing write is never missed): **upsert by id, never "insert"**. Only advance a saved cursor after the page was stored. If the server says `INVALID_CURSOR`, discard that entity's cursor and re-pull it from scratch.

Which permission each feed needs: `products.view` (locations, categories, products, variants), `inventory.view` (stock), `customers.view`, `cash_register.view`. A `403` on one feed just means that role does not use it.

### 2.3 Selling while offline
For each sale create **one operation** at the moment of sale and store it in the outbox with a fresh UUID v4 `client_op_id`:
```json
{ "client_op_id": "…", "op_type": "sale.checkout", "client_created_at": "2026-11-14T09:30:00Z",
  "payload": { "location_id": 1, "register_id": 1, "customer_id": null,
               "items":    [ {"variant_id": 12, "quantity": "2", "unit_price": "1.50"} ],
               "payments": [ {"payment_method": "cash", "amount": "3.00", "tendered_amount": "5.00"} ] } }
```
Print a **local receipt number** that is clearly not the server's; the server assigns the real `sale_number` on sync and returns it.

`client_created_at` is when the sale was made: the server records the sale (and its payments) at that time,
so reports, shifts and "today" show it when it happened, not when it was synced. A time in the future is
brought back to the moment of sync, and a cash sale is never placed before the shift it is paid into was
opened. Online checkouts are always stamped by the server. The fiscal tax invoice is issued at sync.

| `op_type` | payload |
|---|---|
| `sale.checkout` | as above (needs `sales.create` + `sales.checkout`; credit sales also need `customers.credit`) |
| `expense.create` | same fields as `POST /expenses` (no `idempotency_key` needed) |
| `stock.adjust` | same fields as `POST /inventory/adjustments` |
| `customer.payment` | `{customer_id, …POST /customers/{id}/payments body}` |
| `cash.movement` | `{session_id, …POST /cash-sessions/{id}/movements body}` |

**Open a cash session while online**, before going offline. Offline sales are attached to the register's open session.

### 2.4 Uploading
```
POST /sync/push   { "device_id": "tablet-1", "operations": [ … up to 100, in the order they happened … ] }
→ { "results": [ { client_op_id, op_type, status, result, error{code,message}, retryable } ], "server_time" }
```
Handle each result by `status`:

| status | meaning | client action |
|---|---|---|
| `applied` | done | store `result` (`sale_id`, `sale_number`…) against the local record; remove from outbox |
| `duplicate` | done earlier (a retry) | same as `applied` |
| `in_progress` | another request is still processing it | resend later (a few seconds) |
| `error` + `retryable:true` | transient server problem | resend **the identical operation** later |
| `rejected` | a business rule failed; **will not succeed on its own** | move to a "needs attention" list, show `error.code`, continue with the next operations |

Rules: never edit an operation after its first send (same `client_op_id` + different payload ⇒ `IDEMPOTENCY_CONFLICT`); never reuse an id; send in order; a request with a repeated id or more than 100 operations is rejected whole (`400`).

### 2.5 Conflicts a manager must resolve
A rejected operation is **kept on the server**, nothing is lost. Common `error.code`s: `INSUFFICIENT_STOCK` (offline sales exceeded server stock), `DISCOUNT_PERMISSION_REQUIRED` (sold below the *current* list price because the cashier's cached price was stale), `PERMISSION_DENIED`, `CASH_SESSION…` (session closed meanwhile).

```
GET  /sync/operations?status=rejected        (sync.use: own operations; sync.manage: everyone's)
POST /sync/operations/{id}/retry             (sync.manage) re-run as the original user, after fixing the cause (e.g. a stock adjustment)
POST /sync/operations/{id}/retry {"run_as_reviewer": true}
                                             re-run under the manager's authority – use for price conflicts; the sale is
                                             attributed to the manager and the journal records the approval
POST /sync/operations/{id}/dismiss {"note":"…"}   give up (goods never left, duplicate, …)
```
Build a small "Sync issues" screen on top of these; show the original `payload` so the manager sees what was sold.

### 2.6 Closing the day
Do not close a cash session while the outbox still holds operations for it: push first, resolve the rejected ones, then `POST /cash-sessions/{id}/close`.

### 2.7 What is *not* offline
Creating products, customers, users, purchase orders, supplier invoices, returns/refunds/voids and reports need a connection. Stock quantities in the local copy are a snapshot: they can be stale, which is why oversell conflicts exist.

## Money: sale lines are whole cents

From migration `20261126120000_cent_line_amounts`, the server rounds every sale line to whole cents:
* `line_subtotal = round(quantity × unit_price, 2)`, half away from zero (0.75 kg × 1.10 = 0.825 → **0.83**);
* the discount is rounded to cents too;
* VAT added on top is rounded to cents.

Sale totals are therefore always whole cents, and so is the amount a client must collect. To show the
same total before checkout, clients must round the same way: `cents()` in `@chimppos/core` does this.

Partial returns refund whole cents in proportion to the quantity. The return that brings a line back in
full gets exactly what is left, so a line's refunds always add up to what was paid for it.

Sales recorded before this change keep their 4-decimal line amounts.

## Selling in another currency

See `CURRENCIES.md`. In short:
1. Read `GET /currencies` for the accepted currencies and their current rates.
2. Convert each price as `cents(price × rate)`.
3. Send `currency_code` and the `exchange_rate` you priced at on `POST /sales` and `PUT /sales/{id}`.
4. If you get `409 EXCHANGE_RATE_CHANGED`, re-read the rates, re-price, and update the sale.

Payments and refunds are in the sale's currency. Sales on account are only in the shop's own currency.

## Returns on sales with a customer (on account)

From migration `20261208150000_returns_on_customer_accounts`, a return on a sale with a customer first comes
off what the customer still owes on that sale. Cash goes back only for the part that was actually paid.

`GET /api/v1/sales/{id}/account` (`sales.view`) tells a client what to do after a return:

| Field | Meaning |
|---|---|
| `on_account` | `false` for walk-in sales (no other fields); refund as before |
| `total_amount` | the sale total |
| `returned_amount` | value of goods returned so far |
| `paid_amount` | paid at the till, less refunds, plus customer payments allocated to this sale |
| `credited_amount` | credit notes applied to this sale |
| `outstanding_amount` | still owed on the sale (negative when the shop owes the customer) |
| `money_due` | the most that may be refunded now: `max(0, −outstanding_amount)` |

* `POST /sales/returns/{return_id}/refunds` refuses more than `money_due` with `409 REFUND_NOT_DUE`. When
  `money_due` is 0, record the return and show "taken off the customer's account" instead of a refund screen.
* Voiding a sale with a customer refunds only what was paid at the till; the account part is cancelled.
  A sale with no till payments is voided with an empty `refunds` list. A sale with credit notes cannot be voided
  (`409 SALE_HAS_CREDIT_NOTES`): reverse the credit notes first.
* The customer statement shows `sale_return` (minus) and `sale_refund` (plus) lines.
* Customer balances, the unpaid-sales list and allocation and credit-note limits all count returns.
  Existing balances are recalculated when the migration runs.

## Money received but not applied to a sale

A customer payment recorded without allocations (or with money left over) lowers the balance but is not
applied to any sale, so the unpaid-sales list adds up to more than the balance. `GET /customers/{id}/account`
returns, for customers:

| Field | Meaning |
|---|---|
| `balance` | what the customer really owes (negative: in credit) |
| `unapplied_amount` | payments received but not applied to a sale (after reversals) |
| `credit_not_on_sales` | credit notes given on the account rather than against a sale |

`POST /api/v1/customers/{id}/apply-payments` (`customers.payment`) applies that money later, without
taking new money:

```json
{ "unapplied_amount": "101.10", "allocations": [{ "document_id": 812, "amount": "60.00" }, { "document_id": 815, "amount": "41.10" }] }
```

* `unapplied_amount` must be the value the client showed; if it changed meanwhile, `409 FINANCIAL_CONFLICT`
  (reload and try again). This also stops a double click from applying twice.
* Each sale's amount comes from the oldest payments first. A payment already applied to a sale once cannot be
  applied to that sale again (409); use another payment or reverse that allocation first.
* Limits: at most what each sale still owes (409) and at most `unapplied_amount` (400).
* Answer: `{applied_amount, unapplied_amount, allocations:[{payment_id, payment_number, sale_id, amount}]}`.
* The balance does not change; only the unpaid-sales list does.

When taking a new payment, start from `balance`, not from the total of the unpaid sales.

## The shop's logo

The desktop and web apps show the shop's own logo next to its name at the top of the menu (the ChimpPOS chimp when
there is none).

* `GET /api/v1/auth/me` → `company.logo_version`: `0` when there is no logo; changes whenever it does, so clients can
  cache the image by version.
* `GET /api/v1/shop/logo` (any signed-in user) → `{data_url, version}`; `data_url` is `null` when there is no logo.
* `PUT /api/v1/shop/logo` `{data_url}` (`settings.manage`): a `data:image/png|jpeg|webp;base64,…` URL of at most
  256 KB of image. Other types (SVG, GIF), broken data and larger images: `400`. The desktop app scales pictures to fit
  256 × 256 before sending.
* `DELETE /api/v1/shop/logo` (`settings.manage`) → `204`.

## Reports and the dashboard per branch

Every report under `/api/v1/reports/…`, the dashboard and the alerts take `?location_id=<branch>`.

* Without it, people who work at every branch get the whole business; people limited to some branches
  (`PUT /users/{id}/locations`) get only their branches. Asking for a branch you do not work at: `403 LOCATION_NOT_ALLOWED`.
* The dashboard and alerts answer with `location_ids`: the branches covered (`null` = the whole business).
* Sales, payments, returns, refunds, voids, profit and VAT count at the branch of the **sale**; stock, movements and
  counts at their location; tills, shifts and cash movements at the till's branch; deliveries at the receiving branch.
* Not tied to a branch: purchase orders and supplier invoices. `purchasing/summary` keeps them for the whole business
  and says so with `orders_and_invoices_are_whole_business: true`. Overdue orders appear in alerts only for people
  who work at every branch.
* `tax/vat` for one branch has output VAT only: `input_is_whole_business_only: true`, no input VAT and
  `vat_payable: null`. File the VAT return from the whole-business report.

## Stock transfers

These move stock between two locations of the shop.

| Method & path | Permission | Purpose |
|---|---|---|
| `GET /inventory/transfers?status=&location_id=` | `inventory.view` | List transfers (`in_transit`, `received`, `cancelled`) |
| `GET /inventory/transfers/{id}` | `inventory.view` | A transfer and its lines |
| `POST /inventory/transfers` | `inventory.transfer` | `{from_location_id, to_location_id, items:[{variant_id, quantity}], notes?, idempotency_key, receive_now?}` |
| `POST /inventory/transfers/{id}/receive` | `inventory.receive` | `{expected_version, items?:[{item_id, quantity_received}], notes?}`. Lines left out arrived in full. |
| `POST /inventory/transfers/{id}/cancel` | `inventory.transfer` | `{expected_version, reason}`. Only while in transit. |

How a transfer moves stock:
* **Sending** takes the stock out of the source straight away (`transfer_out`). If the source doesn't have
  enough, the request is refused with `409 INSUFFICIENT_STOCK`.
* **Receiving** adds what arrived to the destination (`transfer_in`). A shortfall is recorded on the line
  and is not added anywhere.
* **Cancelling** puts the stock back at the source.
* **`receive_now`** does sending and receiving in one step.

Retrying a send with the same `idempotency_key` returns the original transfer instead of sending twice.

## Stock counts (stock takes)

A count posts what was physically counted at one location, for any number of products at once.

| Method & path | Permission | Purpose |
|---|---|---|
| `GET /inventory/counts?location_id=` | `inventory.view` | List counts, newest first, with how many products differed and the variance at cost |
| `GET /inventory/counts/{id}` | `inventory.view` | A count and its lines (lines with a variance first) |
| `POST /inventory/counts` | `inventory.adjust` | `{location_id, items:[{variant_id, counted_quantity, system_quantity?, counted_at?}], notes?, idempotency_key}` |

How a count changes stock:
* Send **`system_quantity`**: the stock the app showed (or looked up) when that product was counted. The
  stock is adjusted by `counted_quantity − system_quantity`, applied to the stock as it is when the count is
  posted. Sales made while the shelves were being counted are therefore kept, and nothing needs to be
  frozen during a stock take. Leave it out and the product is simply set to the counted quantity.
* Products that matched are recorded with variance 0 and no stock movement; the others get a
  `count_adjustment` movement (`reference_type` `stock_count`).
* If more was sold after counting than was on the shelf, stock stops at zero (or at the reserved quantity);
  the line's `quantity_after` shows the result.
* Each line keeps the product's cost price at posting, so `variance_value` is the variance in money.
* Posted counts cannot be changed or deleted. Retrying with the same `idempotency_key` returns the
  original count; the same key with different lines is `409 IDEMPOTENCY_CONFLICT`.

## Reorder levels and alerts

**Reorder level.** Each product variant can have a `reorder_level`. When the stock at all locations together
is at or below it, the product counts as low on stock. Send it with the variant when creating or
updating a product or variant: a number sets it, `null` clears it, and leaving it out keeps it as it is.
`GET /reports/dashboard` counts low products by their reorder level (a `threshold` still overrides it), and
`GET /reports/inventory/stock?status=low` lists them.

**`GET /reports/alerts`** (`reports.view`) gathers what the owner should look at, as data:

| Section | What |
|---|---|
| `low_stock` | `{count, items}`: products at or below their reorder level |
| `out_of_stock` | `{count, items}`: products with no stock that sold in the last 30 days |
| `till_variances` | shifts closed in the last 7 days whose cash count was off, per currency |
| `tills_open_long` | shifts open for more than 18 hours |
| `overdue_orders` | purchase orders past their expected delivery date |
| `slow_transfers` | transfers in transit for more than 2 days |
| `count_losses` | stock counts in the last 7 days whose difference at cost was negative |
| `voids_today` | `{count, amount, items}`: sales voided today (amounts in the shop's currency) |
| `fiscal` | `{pending_over_an_hour, rejected_last_30_days, days_close_failed}` |
| `sync_rejected` | offline operations waiting for a manager |
| `cost_rises` | deliveries in the last 7 days that cost more than 10% above the item's previous cost |
| `selling_below_cost` | items whose cost is above their selling price (both without VAT) |

## Cost price and profit (weighted average cost)

Each variant's `cost_price` is the **average cost of what is in stock** (without VAT for a VAT-registered
shop: the input VAT is claimed back). The server keeps it up to date; clients only show it.

* **A delivery** (`POST /purchases/{id}/receipts`) blends in: new cost = (stock before × old cost +
  quantity × delivery cost) ÷ stock after, to 4 decimals. With nothing in stock before (or no cost yet)
  the delivery's cost becomes the cost.
* **A customer return or a void** puts the goods back at the cost they were sold at, blended the same way.
* **A sale** records the cost at that moment on each line (`sale_items.unit_cost`); profit reports use it,
  so a later delivery at a new price never changes the profit of past sales.
* **Editing the cost** on a product or variant, or an import, sets it directly (for corrections).
* Stock adjustments, counts and transfers don't change the cost.

`GET /reports/inventory/cost-changes?variant_id=&limit=&offset=` (`reports.view`) is every change with
`old_cost`, `new_cost`, `reason` (`delivery`, `customer_return`, `sale_void`, `manual`, `import`,
`new_product`), the quantity and unit cost that came in, `on_hand_before`, the reference and who did it.

## Importing and exporting products

**`POST /products/import`** (`products.create`; updating existing items also needs `products.update`, and
opening stock needs `inventory.adjust`):

```json
{ "mode": "validate", "location_id": 1,
  "rows": [ { "line": 2, "product": "Cement 50kg", "sku": "CEM-50", "barcode": "6001234567890",
              "category": "Building", "unit": "each", "price": "12.50", "cost": "9.80", "vat": "A",
              "reorder_level": "20", "opening_stock": "100" } ] }
```

Every value is text, as read from the spreadsheet; the server reads the numbers (`"1,234.50"` and `"$12"`
are fine). A row matches an existing item by SKU, then barcode, then product + variant name; a match is
**updated** (empty cells keep what is there; the name and unit are not changed by an import), anything else
is **added** (a new product, or a new variant of an existing product). Unknown categories are created.
`opening_stock` goes into `location_id`, for new items only. `unit` is a unit code or a common spelling
(`pcs`, `kgs`, `litres`…); `vat` is the tax code (blank: the shop's default rate).

`validate` runs the whole import and rolls it back; `apply` saves it, all or nothing: if any row has an
error, nothing is saved and `applied` is `false`. At most 5,000 rows per request. The answer:

```json
{ "applied": true,
  "summary": { "new_products": 3, "new_variants": 1, "updated": 0, "unchanged": 0, "errors": 0,
               "warnings": 0, "categories_created": ["Building"], "stock_rows": 4 },
  "rows": [ { "line": 2, "action": "new_product", "product": "Cement 50kg", "variant": "",
              "changes": ["100 in stock at Main Store"], "errors": [], "warnings": [] } ] }
```

`action` is `new_product`, `new_variant`, `update`, `unchanged` or `error`. Re-importing the same file
changes nothing (opening stock on an item that exists is a warning, not added again).

**`GET /products/export`** (`products.view`) gives `{items: [...]}` in the same layout, with `on_hand`
(all branches) instead of `opening_stock`, so a shop can export, change prices in Excel, and import.

The desktop and web apps read `.xlsx` and `.csv` files and write the template and export as `.xlsx`, with
every cell as text so Excel keeps long barcodes and leading zeros.

## Customers added at the till

A shop can let cashiers add a customer at the till, to put their name (and, for a VAT-registered buyer,
their TIN) on the receipt. It is off unless switched on:

* `PUT /shop/till-customers` `{enabled}` (`settings.manage`); `GET /auth/me` shows it as
  `company.till_can_add_customers`.
* `POST /customers/till` `{name, phone?, tax_number?}` (`sales.create`) adds the customer, with no credit.
  It is refused with `403 TILL_CUSTOMERS_OFF` while the shop has it off.
* The built-in cashier role does not have `customers.manage`: cashiers cannot edit customers or give credit.
  Managers add and change customers with `POST /customers` as before.

## Push notifications for alerts

Phones running a ChimpPOS build with notifications (not Expo Go) can be told about new alerts. The server
checks each shop that has a phone registered every `PUSH_CHECK_SECONDS` (default 300) and sends what is
new since the last check, through Expo's push service (which needs outbound HTTPS to `exp.host`). Each
alert is sent once; one that clears and comes back is sent again. The first check for a shop only records
what is already showing, so turning alerts on does not send a flood of old ones.

All four endpoints need `reports.view`; alerts go only to active users who have it.

| Endpoint | Body | What |
|---|---|---|
| `POST /notifications/devices` | `{token, platform: "ios"\|"android", device_name?}` | this phone wants alerts. `token` is the Expo push token (`ExponentPushToken[…]`). A token already registered moves to the person signing in. Returns `{id, platform, device_name, created_at, push_enabled, check_every_seconds}`. Errors: `INVALID_PUSH_TOKEN`, `INVALID_PLATFORM`. |
| `POST /notifications/devices/remove` | `{token}` | this phone stops (send it when turning alerts off or signing out). 204 whether or not it was registered. |
| `POST /notifications/test` | none | a test notification to the caller's phones. Returns `{sent, failed, removed, errors}`. `NO_PUSH_DEVICE` (404) when the caller has no phone registered, `PUSH_DISABLED` (409) when the server is set not to send. |
| `POST /notifications/check` | none | look for new alerts now instead of at the next check. Returns `{new_alerts: [{key, kind, text}], first_check, notification, delivery}`. |

Each notification has `data: {kind: "alerts"}` (or `"test"`) and uses the Android channel `alerts`.
One new alert reads on its own ("Phone Shop: Low stock" / "Cooking Oil, 5 left"); several are summed up
("Phone Shop: 3 new alerts" and the first three). Phones that the push service says no longer exist
(`DeviceNotRegistered`) are removed.

## Many shops on one server

- `POST /auth/register` creates a shop. On a production server it is open only when `ALLOW_REGISTRATION=true`
  (otherwise only the first shop: `403 REGISTRATION_CLOSED`), and each address may create at most
  `SIGNUPS_PER_HOUR` shops an hour (default 5 in production): `429 SIGNUP_RATE_LIMITED`.
- A suspended shop (`chimpPOS_backend shops suspend`) cannot sign in: after a correct password, login answers
  `403 SHOP_SUSPENDED` with a message that includes the operator's reason. Its existing access tokens and
  refresh tokens are refused at once (401). Show the message as it is.

## Staff per branch

A user works at **every branch** (the default, and every user created before v0.19.0) or **only at the
branches listed** for them. Owners and admins set this in *Users & roles → a user → Branches*, or with
`PUT /api/v1/users/{id}/locations` (`users.manage`):

```json
{ "all_locations": false, "location_ids": [3] }   // only branch 3
{ "all_locations": true }                          // every branch
```

`GET /users` and `GET /users/{id}` return `all_locations` and `location_ids`. You cannot limit your own
branches, and a limited user needs at least one active branch. The change applies from the user's next
request; no new sign-in is needed.

What a user limited to some branches gets:

| Area | Behaviour |
|---|---|
| `GET /locations` | Only their branches. `GET /locations?all=true` lists every location (e.g. where stock may be sent) |
| Registers, shifts | Only their branches' registers; opening, cash movements and closing elsewhere are refused |
| Sales | New sales only at their branches; other branches' sales are left out of `GET /sales` and can't be opened, returned, refunded or voided |
| Stock | Balances and movements of their branches only; adjustments, counts and deliveries only there |
| Transfers | Sent from their branch (to any branch); received at their branch; `receive_now` needs both |
| Offline | `/sync/pull/locations`, `registers` and `stock` hold only their branches. A pushed operation at another branch is `rejected` with `LOCATION_NOT_ALLOWED`, for a manager who works there to retry |
| Reports, dashboard | Not limited yet: they still cover the whole shop |

A refused request answers `403` with code `LOCATION_NOT_ALLOWED`. Apps keep working without changes: the
lists they already use are limited for them, and a till without a register picks the person's first branch.

### Today's sales

`GET /api/v1/sales?today=true` returns only sales completed today in the shop's time zone. The phone app
uses it for people who can't see reports (cashiers): their Sales tab shows today's sales only.

## Pulling several feeds at once

`POST /api/v1/sync/pull` (`sync.use`) returns several feeds in one request, so a till's catch-up is one
round trip:

```json
{ "feeds": { "locations": null, "products": "2026-12-08T10:00:00Z_42_0", "stock": null }, "limit": 1000, "tax_rates": true }
```

The answer has `feeds.<name>` exactly as `GET /sync/pull/{name}` would return it, plus `tax_rates` when
asked. Ask again, with their new cursors, only for the feeds that came back with `has_more`. Up to 10
feeds per request; each needs its own permission, as with the single-feed pull.

## How often the apps talk to the server

The intervals live in one file, `packages/core/src/timing.ts` (`TIMING`): the offline round (1 min), the
catalogue refresh (5 min, one request), the server check (only after 2 min without other contact), how long
page data stays fresh (45 s), the phone's shift check (5 min, Sell tab only), exchange rates (30 min), the
Overview (5 min), the Dashboard (1 min), the Fiscalisation page (2 min) and shift totals (3 min). The phone
makes no requests while it is in the background. An idle phone on the till makes about 40–50 requests an hour.

