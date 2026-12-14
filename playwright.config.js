import { defineConfig } from '@playwright/test'

// Uses the Chrome or Edge already installed, so no browser download is needed.
export default defineConfig({
  testDir: 'e2e',
  timeout: 120000,
  workers: 1,
  reporter: 'list',
  use: { channel: process.env.PW_CHANNEL || 'chrome', viewport: { width: 1440, height: 900 }, trace: 'off' },
})
