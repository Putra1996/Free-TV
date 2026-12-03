import { defineConfig } from '@playwright/test';

const chromiumExecutable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

// Opt-in only: third-party streams can change or be unavailable at any time.
export default defineConfig({
  testDir: './tests/live',
  timeout: 120000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.LIVE_BASE_URL || 'https://free-tv-seven.vercel.app',
    browserName: 'chromium',
    ...(chromiumExecutable ? { launchOptions: { executablePath: chromiumExecutable } } : { channel: 'chromium' }),
    viewport: { width: 1440, height: 1000 },
    screenshot: 'off',
    trace: 'off',
    video: 'off',
  },
});
