import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/support/global-setup.mjs',
  timeout: 30000,
  fullyParallel: false,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: process.env.TEST_URL || 'http://127.0.0.1:3000',
    browserName: 'chromium',
    channel: 'chromium',
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: process.env.TEST_URL || 'http://127.0.0.1:3000/api/health',
    reuseExistingServer: true,
    timeout: 60000,
  },
});
