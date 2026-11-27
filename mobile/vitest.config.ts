import { defineConfig } from 'vitest/config';

// Unit tests cover the plain logic (cart, payment); the screens are tested end to end through the web build.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'] } });
