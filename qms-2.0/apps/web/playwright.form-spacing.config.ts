import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import config from './playwright.config';

export default defineConfig({
  ...config,
  testMatch: ['form-spacing.component.ts'],
  outputDir: join(tmpdir(), 'qms-form-spacing-playwright-results'),
  use: { ...config.use, baseURL: 'http://127.0.0.1:5199' },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5199 --strictPort',
    url: 'http://127.0.0.1:5199/playwright/form-spacing.html',
  },
});
