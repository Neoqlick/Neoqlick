import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC (instead of esbuild) so decorator metadata is emitted, which Nest's DI relies on.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globals: false,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    env: {
      NODE_ENV: 'test',
      // A spec that imports AppModule needs a valid configuration; nothing here connects (port 1).
      DATABASE_URL: 'postgresql://unit:unit@localhost:1/unit',
      JWT_ACCESS_SECRET: 'unit-secret-unit-secret-unit-secret-unit-secret-unit-secret-unit',
    },
  },
});
