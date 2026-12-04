import { defineConfig } from '@playwright/test';

const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/support/global-setup.mjs',
  // Video decoding (especially 4K) is CPU-intensive; serial workers keep
  // timing-sensitive playback and recovery tests reliable on CI runners.
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.TEST_URL || 'http://127.0.0.1:3000',
    browserName: 'chromium',
    ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : { channel: 'chromium' }),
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
