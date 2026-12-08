# ChimpPOS brand

- `mark.svg` — the chimp (the one drawing everything else is made from). Colours: fur `#4a2c1d`, face `#f2cfa5`,
  ears `#e3b487`, brow `#dca777`, eyes and mouth `#2b1a10`. Brand blue `#1d6fdc` (gradient `#2b80ec` → `#1a62c6`).
- `chimppos-mark.svg`, `chimppos-icon.svg` (rounded, desktop and web), `chimppos-icon-square.svg` (phone and stores).
- `make.py` regenerates every icon: `python3 brand/make.py .` from the repo root (needs `rsvg-convert` and Pillow), then
  `cd desktop && npx tauri icon app-icon.png` for the desktop app's icon set. Add `mobile/e2e/screens` as a second
  argument to remake the Play Store screenshots.
- `play-store/` — store icon, feature graphic, screenshots and the listing checklist.

Where it is used: desktop and web favicon, manifest and start-up splash (`desktop/index.html`, `desktop/public/`),
the sidebar (the shop's own logo when it has set one in Settings → Logo), the sign-in screens, and the phone's
icon, adaptive icon, splash and animated start-up (`mobile/app.config.js`, `mobile/assets/`, `mobile/src/components/Splash.tsx`).
