import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../playwright.config';

const baseURL = 'http://127.0.0.1:5204';

export default defineConfig({
  ...config,
  testDir: '.',
  testMatch: 'backup-monitoring.browser.ts',
  outputDir: join(tmpdir(), 'qms-backup-monitoring-playwright-results'),
  timeout: 90_000,
  expect: { timeout: 20_000 },
  use: { ...config.use, baseURL, browserName: 'chromium' },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5204 --strictPort',
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { QMS_DEV_API_URL: 'http://127.0.0.1:1' },
    url: `${baseURL}/console/backup-monitoring`,
    reuseExistingServer: false,
  },
});
