# chimppos.com

The ChimpPOS website: plain HTML, images and Cloudflare Pages settings (`_headers`). There is no build
step. Cloudflare Pages publishes this folder from GitHub on every push; setup:
[backend/docs/CHIMPPOS_COM.md](../backend/docs/CHIMPPOS_COM.md).

- `index.html`: the page. Links: **Open the web app** → `https://app.chimppos.com`; **Start free trial**
  and the contact links → WhatsApp (`263XXXXXXXXX` until the number is filled in).
- `images/`: screenshots of a demo hardware shop, the logo, and `og.png` (the preview shown when the
  link is shared).

To look at it on your computer: `python3 -m http.server 8000 --directory website`, then open
http://localhost:8000.
