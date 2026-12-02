import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 240_000,
  expect: { timeout: 180_000 },
  use: { channel: 'msedge', baseURL: 'http://localhost:5181', viewport: { width: 1440, height: 950 }, acceptDownloads: true },
  webServer: { command: 'npm run dev', url: 'http://localhost:5181', reuseExistingServer: true, timeout: 60_000 },
});
