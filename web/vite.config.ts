/// <reference types="vitest" />
/**
 * The web app is the desktop app's own screens (desktop/src), built for the browser. The ChimpPOS server
 * serves the result (WEB_DIR=web/dist), so there is one copy of every screen to maintain.
 */
import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vite';
import desktop from '../desktop/vite.config';

const desktopDir = fileURLToPath(new URL('../desktop', import.meta.url));
const outDir = fileURLToPath(new URL('./dist', import.meta.url));

export default mergeConfig(desktop, {
  root: desktopDir,
  base: '/',
  // isWebApp() in desktop/src/lib/platform.ts
  define: { 'import.meta.env.VITE_TARGET': JSON.stringify('web') },
  build: { outDir, emptyOutDir: true, sourcemap: false },
});
