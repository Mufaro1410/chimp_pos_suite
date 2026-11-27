/// <reference types="vitest" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Tauri expects a fixed dev port and no screen clearing; harmless for the web build.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // One copy of React, always (hooks break if two versions are bundled).
  resolve: { dedupe: ['react', 'react-dom'] },
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', sourcemap: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false,
  },
});
