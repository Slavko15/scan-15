import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
let chromium;
let playwrightError;
try {
  ({ chromium } = await import('playwright'));
} catch (error) {
  playwrightError = error;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const artifactsDir = path.join(__dirname, 'artifacts');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

function createStaticServer(rootDir) {
  return http.createServer(async (req, res) => {
    try {
      if (!req.url) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
      }
      const requestUrl = new URL(req.url, 'http://127.0.0.1');
      let pathname = decodeURIComponent(requestUrl.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      if (pathname === '/') pathname = '/index.html';
      const filePath = path.join(rootDir, pathname);
      if (!filePath.startsWith(rootDir)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      let stat;
      try {
        stat = await fs.stat(filePath);
      } catch (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      if (stat.isDirectory()) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(filePath);
      stream.on('error', (error) => {
        console.error('Static server stream error', error);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
        }
        res.end('Internal Server Error');
      });
      stream.pipe(res);
    } catch (error) {
      console.error('Static server error', error);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
      }
      res.end('Internal Server Error');
    }
  });
}

async function listSampleReceipts() {
  const samplesDir = path.join(repoRoot, 'tests');
  const entries = await fs.readdir(samplesDir);
  return entries
    .filter((name) => name.toLowerCase().endsWith('.jpeg'))
    .sort((a, b) => a.localeCompare(b));
}

function polygonArea(points) {
  if (!points || points.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    total += current.x * next.y - next.x * current.y;
  }
  return Math.abs(total) / 2;
}

function computeEventDelta(events, startName, endName) {
  if (!Array.isArray(events)) return null;
  const start = events.find((entry) => entry.event === startName && typeof entry.timestamp === 'number');
  const end = events.find((entry) => entry.event === endName && typeof entry.timestamp === 'number');
  if (!start || !end) return null;
  return end.timestamp - start.timestamp;
}

async function captureCanvasArtifact(page, selector, filePath) {
  const summary = await page.evaluate((sel) => {
    const canvas = document.querySelector(sel);
    if (!canvas) return null;
    const width = canvas.width || 0;
    const height = canvas.height || 0;
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx || !width || !height) {
      return {
        width,
        height,
        min: 0,
        max: 0,
        mean: 0,
        dataUrl: width && height ? canvas.toDataURL('image/png') : null,
      };
    }
    const { data } = ctx.getImageData(0, 0, width, height);
    const pixelCount = data.length / 4;
    const sampleStep = Math.max(1, Math.floor(pixelCount / 5000));
    let min = 255;
    let max = 0;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < pixelCount; i += sampleStep) {
      const offset = i * 4;
      const value = data[offset];
      if (value < min) min = value;
      if (value > max) max = value;
      sum += value;
      count += 1;
    }
    return {
      width,
      height,
      min,
      max,
      mean: count ? sum / count : 0,
      dataUrl: canvas.toDataURL('image/png'),
    };
  }, selector);
  assert.ok(summary, `expected canvas ${selector} to exist`);
  if (summary.dataUrl) {
    const base64 = summary.dataUrl.split(',')[1] || '';
    if (base64) {
      const buffer = Buffer.from(base64, 'base64');
      await fs.writeFile(filePath, buffer);
    }
  }
  return summary;
}

function assertCanvasSummary(summary, label) {
  assert.ok(summary.width > 0 && summary.height > 0, `${label} should have dimensions`);
  assert.ok(summary.max - summary.min > 5, `${label} should contain visible content`);
}

const TEST_NAME = 'static receipt detection flow renders screenshots and downloads results';

if (playwrightError) {
  test.skip(TEST_NAME, () => {
    console.warn('Playwright is not available for static fixture test:', playwrightError?.message ?? playwrightError);
  });
} else {
  test(TEST_NAME, { timeout: 300_000 }, async (t) => {
    await fs.rm(artifactsDir, { recursive: true, force: true });
    await fs.mkdir(artifactsDir, { recursive: true });

    const server = createStaticServer(repoRoot);
    await new Promise((resolve) => server.listen(0, resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object' && 'port' in address, 'static server should provide a port');

    t.after(() => new Promise((resolve, reject) => {
      server.close((err) => {
        if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
        else resolve();
      });
    }));

    let browser;
    try {
      browser = await chromium.launch({ headless: true });
    } catch (error) {
      if (error && typeof error.message === 'string' && error.message.includes('Executable')) {
        t.diagnostic('Chromium executable for Playwright is missing. Run `npx playwright install` to download browsers.');
        await new Promise((resolve, reject) => {
          server.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        t.skip('Playwright Chromium browser is not installed');
        return;
      }
      throw error;
    }
    t.after(() => browser.close());

    const fixtures = await listSampleReceipts();
    assert.ok(fixtures.length > 0, 'expected at least one sample receipt image');

    for (const fixtureName of fixtures) {
      await t.test(fixtureName, { timeout: 180_000 }, async (t) => {
        const fixtureBase = path.parse(fixtureName).name;
        const fixtureArtifactsDir = path.join(artifactsDir, fixtureBase);
        await fs.mkdir(fixtureArtifactsDir, { recursive: true });

        const context = await browser.newContext({
          acceptDownloads: true,
          viewport: { width: 1280, height: 900 },
        });
        t.after(() => context.close());

        const page = await context.newPage();
        t.after(() => page.close());

        const targetUrl = `http://127.0.0.1:${address.port}/index.html?fixture=${encodeURIComponent(fixtureName)}`;
        await page.goto(targetUrl, { waitUntil: 'networkidle' });

        await page.waitForFunction(() => Boolean(window.__scannerTestHook?.getSnapshot), { timeout: 30_000 });

        await page.waitForFunction(() => {
          const events = window.__scannerTestHook?.getEvents?.() || [];
          return events.some((entry) => entry.event === 'opencv-ready');
        }, { timeout: 120_000 });

        await page.waitForFunction((name) => {
          const events = window.__scannerTestHook?.getEvents?.() || [];
          return events.some((entry) => entry.event === 'fixture-loaded' && entry.detail?.name === name);
        }, fixtureName, { timeout: 30_000 });

        await page.waitForFunction(() => {
          const events = window.__scannerTestHook?.getEvents?.() || [];
          return events.some((entry) => entry.event === 'detector-ready');
        }, { timeout: 60_000 });

        const detectionHandle = await page.waitForFunction(() => {
          const snapshot = window.__scannerTestHook?.getSnapshot?.();
          if (!snapshot?.bestQuad || snapshot.bestQuad.length !== 4) return false;
          if (!snapshot.binarySize?.width || !snapshot.resultSize?.width) return false;
          return snapshot;
        }, { timeout: 60_000 });
        const detectionSnapshot = await detectionHandle.jsonValue();
        await detectionHandle.dispose();

        assert.equal(detectionSnapshot.bestQuad.length, 4, 'detection should provide four corners');
        assert.ok((detectionSnapshot.detectionConfidence ?? 0) > 0.1, 'detection confidence should be positive');

        const detectionSize = detectionSnapshot.detectionSize?.width
          ? detectionSnapshot.detectionSize
          : detectionSnapshot.fixtureSize;
        assert.ok(detectionSize?.width && detectionSize?.height, 'detection size should be known');
        const detectionArea = polygonArea(detectionSnapshot.bestQuad);
        const coverage = detectionArea / (detectionSize.width * detectionSize.height);
        assert.ok(coverage > 0.2, `detection coverage too small (${coverage.toFixed(3)})`);

        const overlayAlpha = await page.evaluate(() => {
          const canvas = document.getElementById('overlay');
          if (!canvas) return 0;
          const ctx = canvas.getContext('2d');
          if (!ctx || !canvas.width || !canvas.height) return 0;
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          let marked = 0;
          for (let i = 3; i < data.length; i += 64) {
            if (data[i] > 0) {
              marked += 1;
              if (marked > 32) break;
            }
          }
          return marked;
        });
        assert.ok(overlayAlpha > 0, 'overlay should highlight the detected receipt');

        const detectionCanvasSummary = await captureCanvasArtifact(
          page,
          '#view',
          path.join(fixtureArtifactsDir, 'detection.png'),
        );
        assertCanvasSummary(detectionCanvasSummary, 'detection view');

        await page.waitForFunction(() => {
          const snapshot = window.__scannerTestHook?.getSnapshot?.();
          return Boolean(snapshot && snapshot.buttons && snapshot.buttons.scanDisabled === false);
        }, { timeout: 20_000 });

        await page.evaluate(() => window.ReceiptScanner.capture());

        await page.waitForFunction(() => {
          const events = window.__scannerTestHook?.getEvents?.() || [];
          return events.some((entry) => entry.event === 'capture-success');
        }, { timeout: 90_000 });

        const binarySummary = await captureCanvasArtifact(
          page,
          '#binary',
          path.join(fixtureArtifactsDir, 'binary.png'),
        );
        assertCanvasSummary(binarySummary, 'binary canvas');

        const resultSummary = await captureCanvasArtifact(
          page,
          '#result',
          path.join(fixtureArtifactsDir, 'result.png'),
        );
        assertCanvasSummary(resultSummary, 'result canvas');

        const pageScreenshotPath = path.join(fixtureArtifactsDir, 'page.png');
        await page.screenshot({ path: pageScreenshotPath, fullPage: true });

        await page.waitForSelector('#btnDownload:not([disabled])', { timeout: 20_000 });
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          page.click('#btnDownload'),
        ]);
        const suggestedFilename = download.suggestedFilename();
        const downloadPath = path.join(fixtureArtifactsDir, suggestedFilename);
        await download.saveAs(downloadPath);

        const hookData = await page.evaluate(() => ({
          snapshot: window.__scannerTestHook?.getSnapshot?.() || null,
          events: window.__scannerTestHook?.getEvents?.() || [],
        }));

        assert.ok(hookData.events.some((entry) => entry.event === 'download'), 'download event should be present');
        assert.ok(hookData.events.some((entry) => entry.event === 'capture-success'), 'capture-success event should be present');
        assert.ok(hookData.events.some((entry) => entry.event === 'detector-ready'), 'detector-ready event should be present');
        assert.ok(hookData.events.some((entry) => entry.event === 'opencv-ready'), 'opencv-ready event should be present');

        const errorEvents = hookData.events.filter((entry) => typeof entry.event === 'string' && entry.event.includes('error'));
        assert.equal(errorEvents.length, 0, `expected no error events but received: ${errorEvents.map((e) => e.event).join(', ')}`);

        const detectionTimeMs = computeEventDelta(hookData.events, 'fixture-loaded', 'detector-ready')
          ?? computeEventDelta(hookData.events, 'opencv-ready', 'detector-ready');
        const captureDurationMs = computeEventDelta(hookData.events, 'capture-start', 'capture-success');

        const metadata = {
          fixture: fixtureName,
          detection: {
            snapshot: detectionSnapshot,
            area: detectionArea,
            coverage,
            overlayAlpha,
            detectionTimeMs,
            viewSummary: detectionCanvasSummary,
          },
          binary: {
            summary: binarySummary,
            path: path.relative(repoRoot, path.join(fixtureArtifactsDir, 'binary.png')),
          },
          result: {
            summary: resultSummary,
            path: path.relative(repoRoot, path.join(fixtureArtifactsDir, 'result.png')),
          },
          artifacts: {
            page: path.relative(repoRoot, pageScreenshotPath),
            detection: path.relative(repoRoot, path.join(fixtureArtifactsDir, 'detection.png')),
            binary: path.relative(repoRoot, path.join(fixtureArtifactsDir, 'binary.png')),
            result: path.relative(repoRoot, path.join(fixtureArtifactsDir, 'result.png')),
            download: path.relative(repoRoot, downloadPath),
          },
          download: {
            suggested: suggestedFilename,
            savedAs: path.relative(repoRoot, downloadPath),
          },
          capture: {
            durationMs: captureDurationMs,
          },
          events: hookData.events,
        };

        await fs.writeFile(
          path.join(fixtureArtifactsDir, 'metadata.json'),
          `${JSON.stringify(metadata, null, 2)}\n`,
          'utf8',
        );
      });
    }
  });
}
