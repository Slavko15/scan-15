# scan-15

Web-based receipt scanner prototype powered by OpenCV.js.

## Development

1. Serve the static files in this directory (e.g. with `npx serve .`) and open `index.html` in a modern browser.
2. Ensure camera permissions are granted to allow live capture.

## Testing

### Geometry-focused unit tests

```bash
npm test
```

### Playwright scanner regression suite

Install Node.js dependencies first:

```bash
npm install
```

Then choose one of the following browser setup options:

**A. Local Node.js install (no system packages required)**

```bash
npm run playwright:browsers
```

**B. Docker wrapper (bypasses host dependency issues)**

```bash
docker run --rm -it \
  -v "$(pwd)":/workspace \
  -w /workspace \
  mcr.microsoft.com/playwright:v1.42.0-focal \
  npm run test:scanner
```

Run the scanner suite locally with:

```bash
npm run test:scanner
```

The CI workflow executes the stricter variant:

```bash
npm run test:scanner:ci
```

CI also provisions browsers with:

```bash
npm run playwright:browsers:ci
```

This command installs all Playwright browsers on Linux runners (with a Chromium-only fallback when system dependencies cannot be fetched) while skipping the extra packages on macOS and Windows.

## Troubleshooting

### `npx playwright install --with-deps` fails with apt 403 errors

Some environments block the Debian/Ubuntu repositories that `--with-deps` uses to install system libraries. Use one of the following workarounds:

* Run the Docker-based workflow from option B above to execute tests inside the official Playwright image.
* Skip the `--with-deps` flag and rely on `npm run playwright:browsers`, which installs only the Playwright-managed Chromium browser.
