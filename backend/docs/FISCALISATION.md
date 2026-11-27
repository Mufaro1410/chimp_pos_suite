# VAT and ZIMRA fiscalisation

ChimpPOS charges VAT per product and can fiscalise every sale. Fiscalising a sale means signing it as a
receipt for ZIMRA's Fiscalisation Data Management System (FDMS) and reporting it there. The printed
receipt then carries a verification code and a QR code.

There are three device modes:

| Mode | What it is for | Where receipts go | What is printed |
|---|---|---|---|
| `simulation` | Training, demonstrations, and showing businesses what compliance looks like | The **built-in FDMS simulator** in this backend | Every receipt says **"SIMULATION – NOT A FISCAL TAX INVOICE"**. The QR code opens `/fdms-sim/verify/…` on *this* server, never ZIMRA. |
| `zimra_test` | Testing a real ZIMRA virtual device | `https://fdmsapitest.zimra.co.zw` | A FISCAL TAX INVOICE with ZIMRA's test QR address |
| `zimra_production` | Live fiscalisation | `https://fdmsapi.zimra.co.zw` | A FISCAL TAX INVOICE with ZIMRA's QR address |

Only one device can be active per shop. Set one up in the desktop app under
**Administration → Fiscalisation**, or with the API below.

## VAT

* **Settings → VAT**: turn on VAT registration and enter the TIN (10 digits) and the VAT number (9 digits).
  This is required before any fiscal device can be set up.
* **Prices include VAT** (the default): the shelf price is what the customer pays, and the VAT is extracted
  from it (4 dp per line). Turn this off to have VAT added on top (rounded to cents per line). Both sides
  use banker's rounding, so the till and the server always agree on the total.
* **VAT categories**: every new shop gets these three.

  | Code | Category | Rate |
  |---|---|---|
  | A | Standard (default) | 15.5% |
  | B | Zero rated | 0% |
  | C | Exempt | none |

  Each product variant uses the default category unless another is chosen.
* **Server is authoritative**: the server applies the product's category to each line. A client that sends
  a different `tax_rate` gets `400 INVALID_TAX`.
* **History is frozen**: each sale line stores its tax code, whether it is exempt, and whether it is inclusive.
  Changing a rate later does not alter past sales.
* Reports compute gross profit on the amount net of VAT.

## VAT report

*Reports → VAT* (`GET /api/v1/reports/tax/vat?from=&to=`, permission `reports.view`) sets out a period the way a VAT
return needs it. *Last month* is one click.
* **Output VAT** by category: sales, credit notes (returns and voids), net supplies and VAT, plus totals of
  standard-rated, zero-rated and exempt supplies.
* **Input VAT** from posted supplier invoices.
* **VAT payable**, or refundable, is output VAT less input VAT.
* **Per currency:** each currency is accounted for separately. The shop's own currency comes first, then a
  full section for each other currency used in the period, such as ZiG (`other_currencies_vat`). Nothing is
  converted.

Days run midnight to midnight in the shop's time zone. Every document counts in the period it happened:
* a sale when it was made, even if it is voided later (a void keeps the original sale time; migration
  `20261126130000_void_keeps_sale_time`);
* a return or void when it was made;
* a supplier invoice on its invoice date.

Supplier credit notes are shown as a note and left out of the figures, because they don't record their VAT
separately.

## How a sale is fiscalised

1. **Sign in the checkout transaction.** Checkout, a return, or a void calls `fiscal::issue` inside the same
   database transaction.
   * The active device is locked. A fiscal day is opened if none is open.
   * A signed receipt is stored: an invoice for a sale, or a credit note for a return or void.
   * Day counters are updated.
   * If signing fails, the sale is refused with `409 FISCALISATION`. A sale never completes unsigned.
2. **Deliver in the background.** After commit, the worker (`fiscal::worker`) does the network work, in order:
   * reports the opening of the fiscal day;
   * submits the pending receipts;
   * closes days that have been asked to close.

   If the FDMS can't be reached, the sale still completes. The receipt stays `pending` with the error and
   is retried, and `POST /fiscal/sync` retries at once.
3. **Print.** The receipt shows:
   * the taxpayer, TIN and VAT number;
   * the device ID and serial number;
   * the fiscal day and the invoice number (counter/global number);
   * a VAT table with net, VAT and amount for each code;
   * the verification code (`XXXX-XXXX-XXXX-XXXX`) and the QR code.

   Credit notes print the same way, from *Sales history → sale → Print credit note*.
4. **Close the day.** *Fiscalisation → Close fiscal day* totals the day's counters, signs them, and reports
   the close. The app warns you once a day has been open for 24 hours. The Z report can be printed from the
   Fiscal days tab.

Signing follows the Fiscal Device Gateway API v7.2:
* each receipt is hashed (SHA-256) and signed with ECDSA P-256;
* receipts are chained through the previous receipt's hash;
* the QR data is the first 16 hex characters of the MD5 of the signature;
* credit notes carry negative amounts.

The unit tests in `services/fiscal/signing.rs` check the signing strings against the spec's examples.

## The simulator

The simulator lives in `services/fdms_sim.rs` and stores its data in the `sim_fdms_*` tables.

* It implements `GetConfig`, `GetStatus`, `OpenDay`, `SubmitReceipt` and `CloseDay`.
* It verifies each receipt's hash and signature against the device's public key. A forged or tampered
  receipt is refused with `RCPT020`.
* It checks the receipt chain, counters, totals and tax rules, using ZIMRA's error codes `RCPT010`–`RCPT027`.
  Warnings mark a receipt "Yellow".
* It checks the day's counters and signature on close.

**The verify page** at `GET /fdms-sim/verify/{code}` is public: it is where a simulated QR code leads.
* It shows a large "SIMULATION — NOT A ZIMRA FISCAL TAX INVOICE" banner, the receipt, and its validation colour.
* A tampered code shows "not found".

**Making the QR code scannable from a phone:** the QR link is built from `PUBLIC_BASE_URL`, falling back to
`http://HOST:PORT`. Set it to an address the phone can reach, such as `http://192.168.1.20:3000`, and run
the backend with `HOST=0.0.0.0`.

**Testing the real HTTP client against the simulator:** with `FDMS_SIM_HTTP=true` (refused in production),
the simulator is also served at `/fdms-sim/Device/v1/{deviceId}/{op}`. Point a device's `api_url` there.

## Going live with ZIMRA

> The ZIMRA connection follows the published v7.2 specification and has been tested against the simulator,
> both in process and over HTTP. It has **not yet been tested against ZIMRA's servers**, which were not
> reachable from the build environment. Do the test-environment step below before any live use.

1. **Apply to ZIMRA** for a virtual fiscal device (an "FDMS-compatible" device for your software). ZIMRA
   issues a **device ID**, a **serial number** and an **8-character activation key**.
   * The device model name and version sent in the headers default to `ChimpPOS` and the app version.
   * ZIMRA may require your software to be approved for its device model.
2. **Register in the test environment.** Use *Fiscalisation → Register a ZIMRA device…* and choose **Test**.
   * ChimpPOS makes a P-256 key, sends a certificate request (CN `ZIMRA-{serial}-{deviceID:010}`) to
     `RegisterDevice`, and stores the certificate it gets back.
   * From then on, calls use mutual TLS with that certificate.
3. **Trade for a few days on the test device**:
   * Make sales, returns, voids and sales on account.
   * Close the day each evening.
   * Check that every receipt is **Accepted**, that day closes succeed, and that the QR codes open
     ZIMRA's verification page with the right details.
4. **Retire the test device**: close its day first, then retire it.
5. **Register the production device** the same way, choosing **Production**.
6. **Run day close every trading day**, within 24 hours of the day's first receipt.

## API

All endpoints are under `/api/v1` and need a bearer token.

| Method & path | Permission | Purpose |
|---|---|---|
| `GET /tax/settings` · `PUT /tax/settings` | `settings.view` · `settings.manage` | VAT registration, TIN, VAT number, prices include VAT (PUT needs `expected_version`) |
| `GET /tax/rates` · `POST /tax/rates` · `PUT /tax/rates/{id}` | `products.view` · `settings.manage` | VAT categories |
| `GET /fiscal/status` | `fiscal.view` | Active device, current day, pending, rejected and accepted counts, last error |
| `POST /fiscal/devices/simulation` | `fiscal.manage` | Start the simulator device |
| `POST /fiscal/devices/zimra` | `fiscal.manage` | `{environment: test\|production, device_id, serial_no, activation_key}` |
| `POST /fiscal/devices/retire` | `fiscal.manage` | Retire the active device (its day must be closed) |
| `POST /fiscal/days/close` | `fiscal.manage` | Close the open fiscal day |
| `GET /fiscal/days` · `GET /fiscal/days/{id}` | `fiscal.view` | Days, and the X/Z report with its counters |
| `GET /fiscal/receipts?status=` | `fiscal.view` | Fiscal receipts with status and validation errors |
| `POST /fiscal/sync` | `fiscal.manage` | Deliver pending work now |
| `GET /sales/{id}/fiscal` | `sales.view` | Printable fiscal documents for a sale: its invoice and any credit notes |
| `GET /fdms-sim/verify/{code}` | public | Simulator verification page |

`fiscal.view` and `fiscal.manage` are granted to the owner, admin and manager roles.
