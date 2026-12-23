import { defineConfig, devices } from '@playwright/test'

// Browser tests in e2e/. They run the real app against a fake backend
// (e2e/fakeBackend.js), so they need no API keys and no Python server.
const PORT = 5199 // not 5173, so a dev server you have open is left alone

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
  projects: [
    // hasTouch: the board is built for tablets, and some tests use fingers.
    { name: 'chromium', use: { ...devices['Desktop Chrome'], hasTouch: true } },
  ],
  // The dev server, not a build: it exposes window.__alphaEditor to the tests.
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
  },
})
