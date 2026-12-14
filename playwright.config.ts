import { defineConfig } from '@playwright/test';

// The Electron smoke test only: `_electron` drives the Electron binary, so no browser download is needed.
export default defineConfig({ testDir: 'test/smoke', testMatch: '*.spec.ts', timeout: 90_000, workers: 1, reporter: 'list' });
