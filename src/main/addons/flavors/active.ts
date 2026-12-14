// Default flavor entrypoint for TypeScript & Vitest (`community`).
// Overridden at build time by `electron.vite.config.ts` when `BUILD_FLAVOR=commercial` or `BUILD_FLAVOR=arthara`.
export { ACTIVE_BUILD_FLAVOR, createFlavorAddons } from './community';
