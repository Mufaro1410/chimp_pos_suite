# ChimpPOS on Google Play (internal testing)

Everything the Play Console asks for, ready to paste or upload. Images in this folder are made by
`python3 brand/make.py . mobile/e2e/screens` (run from the repo root after the phone browser suite has
taken its screenshots).

## Files to upload

| Play Console field | File |
|---|---|
| App icon (512 × 512) | `icon-512.png` |
| Feature graphic (1024 × 500) | `feature-graphic-1024x500.png` |
| Phone screenshots (2–8) | `screenshots/01-…06-….png` (1080 × 1920) |

The screenshots come from the test suite, so they show test shop names. For the public listing, retake them
with the demo shop (`npm run seed:demo`) or your own shop.

## Store listing

- **App name:** ChimpPOS
- **Short description (80 characters max):** Point of sale for your shop: sell, count stock and see the day from your phone.
- **Full description:**

> ChimpPOS is the phone app for shops that run ChimpPOS.
>
> • Sell at the till: scan barcodes, take cash, card, mobile money or a sale on account, and print or share the receipt.
> • Keep selling when the internet drops: sales are kept on the phone and sent when the connection is back.
> • US dollars and ZiG, VAT at 15.5%, and ZIMRA fiscal receipts when your shop is fiscalised.
> • Stock: look up an item, count the shelves, receive deliveries and move stock between branches.
> • Owners and managers see today's takings, profit, a 7-day trend and what needs attention.
> • Alerts for low stock, a till that came up short and more.
>
> ChimpPOS works with your shop's ChimpPOS server. Connect the phone once by scanning the code in the desktop app
> (Settings → Connect a phone).

- **Category:** Business. **Tags:** point of sale, inventory.
- **Contact email:** your support address. **Privacy policy URL:** see below.

## Privacy policy

The web app serves it at **`https://<your server>/privacy.html`** (file: `desktop/public/privacy.html`).
Fill in the highlighted parts (business name, address, email, date) before you submit.

## Data safety form (answers that match what the app does)

- **Does the app collect or share user data?** Yes, collects. **Shared with third parties:** No (Expo and Firebase only deliver
  notifications on your behalf, which Google counts as service providers, not sharing).
- **Data types collected**, all for *App functionality* and *Account management*, none optional except where noted:
  - Personal info: **Name**, **Email address** (optional), **User IDs**.
  - Financial info: **Purchase history** (the shop's sales and customer accounts).
  - Personal info: **Phone number** and **Address** of the shop's customers, when the shop records them.
  - Device or other IDs: the push-notification token (optional, only when alerts are on).
- **Not collected:** location, contacts, photos (the camera only reads barcodes), audio, health, browsing, app activity analytics.
- **Is all data encrypted in transit?** Answer **Yes only if every shop uses HTTPS**. The app also allows plain `http://`
  for servers on the shop's own network, so if you keep that, answer **No**.
- **Can users ask for their data to be deleted?** Yes: staff through the shop's owner; shop owners by contacting you
  (the privacy policy says how).

## App access (for Google's reviewers)

The app does nothing until it is connected to a server, so give reviewers a way in: a demo shop on a hosted
server, its **connect code or server address + shop ID**, and a username and password. Put these under
*App content → App access → All or some functionality is restricted*.

## Build and upload

1. `cd mobile && npx eas-cli build --platform android --profile production` makes a signed `.aab`
   (EAS keeps the signing key and raises the version code on every build).
2. Create the app in the Play Console (package **com.chimppos.mobile**), fill in the listing, data safety,
   content rating (questionnaire: no violence, no user-generated content to share publicly) and target audience (18+).
3. Upload the `.aab` to **Testing → Internal testing**, or let EAS do it: `npx eas-cli submit --platform android --profile production`
   (needs a Google service account key; the profile sends to the internal track as a draft).
4. Add testers by email, then share the opt-in link.
