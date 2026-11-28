# ChimpPOS web app

The full ChimpPOS back office and till in a browser. It is the desktop app's screens (`desktop/src`)
built for the browser, and the ChimpPOS server serves it, so opening the server's address shows it.

```bash
npm run dev -w @chimppos/web              # development: http://127.0.0.1:5174, /api passed to the backend on :3000
npm run build -w @chimppos/web            # → web/dist
WEB_DIR=$PWD/web/dist ./backend/target/release/chimpPOS_backend serve
```
Open `https://<your server>/?shop=<shop id>` once; the browser remembers the shop. The desktop app shows
this link under **Settings → Connect a phone**.

Differences from the desktop app:
* Receipts print through the browser's print dialog (direct USB/network printing and the cash drawer
  need the desktop app).
* Sign-in lasts as long as on the desktop, but the session is kept in a secure cookie that page scripts
  cannot read.

Tests: `npm run test:e2e -w @chimppos/web` (backend running with `WEB_DIR` pointing at `web/dist`).
