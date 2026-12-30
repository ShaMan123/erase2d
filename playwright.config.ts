import { defineConfig, devices } from '@playwright/test';

const PORT = 5199;

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/test-results',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'e2e/test-report', open: 'never' }],
  ],
  fullyParallel: true,
  use: {
    baseURL: `http://localhost:${PORT}/erase2d/`,
  },
  webServer: {
    command: `npm run dev -w @erase2d/app -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/erase2d/e2e.html`,
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
