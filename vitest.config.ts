import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@flavor-addons': resolve('src/main/addons/flavors/active.ts'),
    },
  },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
