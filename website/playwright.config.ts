import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4336';

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL,
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    viewport: { width: 1366, height: 820 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/serve.mjs',
    url: baseURL,
    timeout: 30_000,
    env: { ASTRO_TELEMETRY_DISABLED: '1' },
  },
});
