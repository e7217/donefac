import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

const cachedBrowser = '/home/sfa/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome';
const externalUrl = process.env.DONEFAC_TEST_URL;
const testWebPort = process.env.DONEFAC_TEST_WEB_PORT || '5179';
const testApiPort = process.env.DONEFAC_TEST_API_PORT || '5189';
const testUrl = `http://127.0.0.1:${testWebPort}`;
// Chrome renames downloads with non-ASCII names to "download" under a non-UTF-8 locale such as LANG=C.
const utf8Locale = [process.env.LC_ALL, process.env.LC_CTYPE, process.env.LANG].find(Boolean)?.toLowerCase().replace('-', '').includes('utf8');
export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: externalUrl || testUrl,
    // Existing editing scenarios start with their tools open. compact-work and document-header-menu
    // use a clean browser to cover defaults and switching views.
    storageState: { cookies: [], origins: [{ origin: new URL(externalUrl || testUrl).origin, localStorage: [
      { name: 'donefac.documents.toolbar.v1', value: 'on' },
      { name: 'donefac.gantt.detailed.v1', value: 'on' },
      { name: 'donefac.issues.search.v1', value: 'on' },
    ] }] },
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    actionTimeout: 10_000,
    screenshot: 'only-on-failure',
    launchOptions: {
      ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : existsSync(cachedBrowser) ? { executablePath: cachedBrowser } : {}),
      args: ['--no-sandbox'],
      ...(!utf8Locale ? { env: { ...process.env, LC_ALL: 'C.UTF-8' } } : {}),
    },
  },
  ...(!externalUrl ? { webServer: {
    command: 'node scripts/browser-test-server.mjs',
    url: `${testUrl}/api/health`,
    env: { DONEFAC_TEST_WEB_PORT: testWebPort, DONEFAC_TEST_API_PORT: testApiPort },
    reuseExistingServer: false,
    timeout: 130_000,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 12_000 },
  } } : {}),
});
