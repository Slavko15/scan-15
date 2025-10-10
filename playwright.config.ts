import { defineConfig, devices } from 'playwright/test';

const isCI = !!process.env.CI;
const baseLaunchArgs = ['--disable-dev-shm-usage', '--no-sandbox'];
const chromiumLaunchArgs = [
  ...baseLaunchArgs,
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--use-file-for-fake-video-capture=tests/fixtures/receipt.y4m',
];

export default defineConfig({
  testDir: 'tests',
  testMatch: /.*\.pw\.spec\.[jt]s/,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: isCI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
  ],
  use: {
    trace: 'on-first-retry',
    video: 'on-first-retry',
    screenshot: 'only-on-failure',
    viewport: { width: 390, height: 844 },
    launchOptions: isCI ? { args: baseLaunchArgs } : undefined,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        launchOptions: isCI ? { args: chromiumLaunchArgs } : undefined,
        video: 'on-first-retry',
      },
    },
    {
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 390, height: 844 },
        launchOptions: isCI ? { args: baseLaunchArgs } : undefined,
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 390, height: 844 },
        launchOptions: isCI ? { args: baseLaunchArgs } : undefined,
      },
    },
  ],
});
