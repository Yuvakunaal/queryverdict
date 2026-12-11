import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: { __DUCKDB_WASM_VERSION__: JSON.stringify('test'), __DUCKDB_WASM_BYTES__: JSON.stringify({ eh: 1000, mvp: 2000 }) },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
