import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

const ALLOWED_FLAVORS = new Set(['community', 'commercial', 'arthara']);
const flavor = (process.env.BUILD_FLAVOR ?? 'community').toLowerCase();
if (!ALLOWED_FLAVORS.has(flavor)) {
  throw new Error(`Invalid BUILD_FLAVOR "${flavor}". Expected one of: community, commercial, arthara`);
}
const flavorEntry = resolve(`src/main/addons/flavors/${flavor}.ts`);

// Two pages and two preloads: the app (index) and the hidden MCP chart image page (render). The main build also emits the stdio
// bridge (mcp-bridge), which AI clients run as plain Node next to the app's own entry.
export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@flavor-addons': flavorEntry,
      },
    },
    define: {
      __BUILD_FLAVOR__: JSON.stringify(flavor),
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts'), 'mcp-bridge': resolve('src/mcp/bridge-main.ts') },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts'), render: resolve('src/preload/render.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [react()],
    define: {
      __BUILD_FLAVOR__: JSON.stringify(flavor),
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html'), render: resolve('src/renderer/render/index.html') },
      },
    },
  },
});
