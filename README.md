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

### Scanner regression suite

Install Node.js dependencies first:

```bash
npm install
```

Run the Node.js-based scanner regression suite with:

```bash
npm run test:scanner
```

This suite includes an optional camera pipeline regression that dynamically imports Playwright. If Playwright is not installed, the test will be skipped automatically. To exercise the full pipeline, install Playwright manually:

```bash
npm install --save-dev playwright
npx playwright install
```

For CI environments, use the stricter variant:

```bash
npm run test:scanner:ci
```
