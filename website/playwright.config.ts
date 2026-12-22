import { defineConfig } from '@playwright/test';

const liveURL = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = liveURL || new URL(process.env.SITE_BASE_PATH || '/', 'http://127.0.0.1:4336').href;

export default defineConfig({
  testDir: './tests',
  timeout: liveURL ? 120_000 : 30_000,
  use: {
    baseURL,
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    viewport: { width: 1366, height: 820 },
    trace: 'retain-on-failure',
  },
  webServer: liveURL ? undefined : {
    command: 'node tests/serve.mjs',
    url: baseURL,
    timeout: 30_000,
    env: { ASTRO_TELEMETRY_DISABLED: '1' },
  },
});
