/// <reference types="vitest" />
/**
 * The web app is the desktop app's own screens (desktop/src), built for the browser. The ChimpPOS server
 * serves the result (WEB_DIR=web/dist), so there is one copy of every screen to maintain.
 */
import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vite';
import desktop from '../desktop/vite.config';

// The backend to pass /api to in development (npm run dev / preview).
const backend = process.env.CHIMP_API ?? 'http://127.0.0.1:3000';
// The browser sees one address, as on a hosted server, so the cookie sign-in works as in production.
const proxy = { '/api': { target: backend, changeOrigin: true }, '/health': { target: backend, changeOrigin: true }, '/fdms-sim': { target: backend, changeOrigin: true } };

const desktopDir = fileURLToPath(new URL('../desktop', import.meta.url));
const outDir = fileURLToPath(new URL('./dist', import.meta.url));

export default mergeConfig(desktop, {
  root: desktopDir,
  base: '/',
  // isWebApp() in desktop/src/lib/platform.ts
  define: { 'import.meta.env.VITE_TARGET': JSON.stringify('web') },
  build: { outDir, emptyOutDir: true, sourcemap: false },
  // 5173 is the desktop app's development port
  server: { port: 5174, strictPort: true, host: '127.0.0.1', proxy },
  preview: { port: 5174, strictPort: true, host: '127.0.0.1', proxy },
});
