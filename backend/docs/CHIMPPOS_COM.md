# chimppos.com: the website, the web app and the server

| Address | What | Where |
|---|---|---|
| `chimppos.com` (`www.` redirects to it) | The website (`website/` in this repo) | Cloudflare Pages, deployed from GitHub on every push |
| `app.chimppos.com` | The web app **and** the API (the address the desktop and phone apps connect to) | The Lightsail server: Caddy → ChimpPOS |

The web app and the API share one address on purpose: the web app signs in with a cookie that only
works on the address it was loaded from. Release builds of the desktop and phone apps start with
`https://app.chimppos.com` as the server address (development builds don't; a build can choose another
with `VITE_DEFAULT_SERVER` / `EXPO_PUBLIC_DEFAULT_SERVER`).

Do the steps in this order.

## 1. The server's address (Cloudflare DNS)

Cloudflare → **chimppos.com** → **DNS** → **Records** → **Add record**:

| Type | Name | IPv4 address | Proxy status |
|---|---|---|---|
| A | `app` | your Lightsail **static IP** | **DNS only** (grey cloud) |

"DNS only" lets Caddy get its HTTPS certificate the normal way. (Switching the proxy on later: step 6.)

Check from your PC after a minute: `ping app.chimppos.com` shows the static IP.

## 2. The server

In Lightsail, the instance's **Networking** tab must allow **HTTP (80)** and **HTTPS (443)**.

On the server, in `~/chimppos/backend/deploy/aws/.env.aws`:

```bash
API_DOMAIN=app.chimppos.com
```

Then:

```bash
cd ~/chimppos/backend/deploy/aws
docker compose --env-file .env.aws up -d --no-build
docker compose --env-file .env.aws logs --tail 20 caddy     # look for "certificate obtained successfully"
```

Open `https://app.chimppos.com`: the ChimpPOS sign-in page. `https://app.chimppos.com/health` answers
`{"status":"ok","database":"connected"}`.

## 3. The website (Cloudflare Pages from GitHub)

The site is plain files in `website/`: no build step.

1. Push this repo to GitHub as usual (the `website/` folder included).
2. Cloudflare → **Workers & Pages** → **Create** → the **Pages** tab → **Import an existing Git
   repository** (Cloudflare's wording moves around; you want *Pages*, connected to Git).
3. Connect GitHub. When GitHub asks which repositories Cloudflare may see, choose **Only select
   repositories** and pick this one.
4. Set up the build:

   | Setting | Value |
   |---|---|
   | Project name | `chimppos` |
   | Production branch | `main` (or the branch you push to) |
   | Framework preset | None |
   | Build command | *(leave empty)* |
   | Build output directory | `website` |

5. **Save and Deploy**. You get a `chimppos.pages.dev` address: check the site there.
6. Only redeploy when the website changes: the project → **Settings** → **Builds** → **Build watch
   paths** → Include `website/*`. (Pushes that only change the apps then skip the website.)

From now on, every push that changes `website/` publishes the site by itself within a minute or two.
Pushes to other branches get their own preview address, so you can check a change before merging it.

## 4. chimppos.com and www

The Pages project → **Custom domains** → **Set up a custom domain** → `chimppos.com` → **Activate
domain**. Do the same for `www.chimppos.com`. Cloudflare adds the DNS records itself because the domain
is already on Cloudflare.

Then send `www` to the main address: Cloudflare → **chimppos.com** → **Rules** → **Redirect Rules** →
**Create rule** from the template **Redirect from WWW to root**, and deploy it.

Check: `https://chimppos.com` shows the website; **Open the web app** goes to `https://app.chimppos.com`;
`https://www.chimppos.com` ends up on `https://chimppos.com`.

## 5. Before people see it

- **WhatsApp number:** the website's trial and contact buttons use `263XXXXXXXXX`, and the footer shows
  `+263 XX XXX XXXX`. Put your number in both, e.g. for 0771 234 567:

  ```bash
  sed -i 's/263XXXXXXXXX/263771234567/g; s/+263 XX XXX XXXX/+263 77 123 4567/' website/index.html
  ```

- **hello@chimppos.com:** Cloudflare → **chimppos.com** → **Email** → **Email Routing** → enable it →
  **Routing rules** → `hello@chimppos.com` → **Send to an email** → your Gmail (confirm the email
  Cloudflare sends there). Receiving only; replies come from your Gmail.
- **ZIMRA wording:** the site describes ZIMRA fiscalisation as working. Until it has been tested against
  ZIMRA's test system, keep the site to people you're demonstrating to.

## 6. Later: the Cloudflare proxy for app.chimppos.com (optional)

The orange cloud hides the server's address and filters attacks. To use it without breaking HTTPS:
first set **SSL/TLS** → **Overview** → mode **Full (strict)**; then switch the `app` record to
**Proxied**. Caddy keeps renewing its certificate through the proxy. Cloudflare stops a request after
100 seconds; nothing in ChimpPOS takes that long (a 5,000-row product import takes about 15).
