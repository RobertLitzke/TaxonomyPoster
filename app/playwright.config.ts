import { defineConfig } from '@playwright/test';

// PW_CHANNEL=msedge (or chrome) uses an installed browser instead of Playwright's own.
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: 'tests/browser',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { channel, viewport: { width: 1600, height: 1000 }, trace: 'retain-on-failure' },
});
