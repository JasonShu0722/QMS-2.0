import { defineConfig } from '@playwright/test';
import config from './playwright.config';

export default defineConfig({
  ...config,
  testMatch: 'weak-network-performance.browser.ts',
  use: { ...config.use, browserName: 'chromium', launchOptions: { args: ['--enable-unsafe-swiftshader'] } },
});
