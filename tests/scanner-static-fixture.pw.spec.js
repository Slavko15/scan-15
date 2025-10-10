import { test, expect } from 'playwright/test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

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
      } catch (error) {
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
  if (!Array.isArray(points) || points.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    const next = points[(i + 1) % points.length];
    total += current.x * next.y - next.x * current.y;
  }
  return Math.abs(total) / 2;
}

async function summarizeCanvas(locator) {
  return locator.evaluate((canvas) => {
    const width = canvas.width || 0;
    const height = canvas.height || 0;
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) {
      return { width, height, min: 0, max: 0, mean: 0, nonZero: 0 };
    }
    const { data } = ctx.getImageData(0, 0, width, height);
    const pixelCount = data.length / 4;
    const sampleStep = Math.max(1, Math.floor(pixelCount / 4000));
    let min = 255;
    let max = 0;
    let total = 0;
    let nonZero = 0;
    let count = 0;
    for (let i = 0; i < pixelCount; i += sampleStep) {
      const offset = i * 4;
      const value = Math.round((data[offset] + data[offset + 1] + data[offset + 2]) / 3);
      min = Math.min(min, value);
      max = Math.max(max, value);
      total += value;
      if (value > 0) nonZero += 1;
      count += 1;
    }
    const mean = count ? total / count : 0;
    return { width, height, min, max, mean, nonZero, sampleStep };
  });
}

const fixtures = await listSampleReceipts();
assert.ok(fixtures.length > 0, 'expected at least one sample receipt fixture');

let server;
let serverOrigin;

const runScannerSuite = !process.env.PW_TEST_SUITE || process.env.PW_TEST_SUITE === 'scanner';

test.describe('scanner static fixture regression', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(!runScannerSuite, 'Scanner suite disabled via PW_TEST_SUITE environment variable');

  test.beforeAll(async () => {
    server = createStaticServer(repoRoot);
    await new Promise((resolve) => server.listen(0, resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object' && 'port' in address, 'server should expose a port');
    serverOrigin = `http://127.0.0.1:${address.port}`;
    console.log(`[scanner] Static server listening on ${serverOrigin}`);
  });

  test.afterAll(async () => {
    if (!server) return;
    await new Promise((resolve, reject) => {
      server.close((err) => {
        if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err);
        else resolve();
      });
    });
  });

  test.beforeEach(async ({ context, browserName }) => {
    assert.ok(serverOrigin, 'server origin should be defined');
    await context.grantPermissions(['camera'], { origin: serverOrigin });
    await context.addInitScript(({ useMockCamera }) => {
      let state = 123456789;
      Math.random = () => {
        state = (state * 48271) % 0x7fffffff;
        return state / 0x7fffffff;
      };

      if (!useMockCamera) {
        return;
      }

      const buildMockStream = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext('2d');
        let frame = 0;
        const draw = () => {
          frame += 1;
          ctx.fillStyle = '#1a1a1a';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#f5f5f5';
          const padding = 40 + (frame % 10);
          ctx.fillRect(padding, padding, canvas.width - padding * 2, canvas.height - padding * 2);
        };
        draw();
        const interval = setInterval(draw, 1000 / 30);
        const stream = canvas.captureStream(30);
        const [track] = stream.getVideoTracks();
        if (track) {
          const stop = track.stop.bind(track);
          track.stop = () => {
            clearInterval(interval);
            stop();
          };
        }
        return stream;
      };

      const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
      if (!navigator.mediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', {
          value: {},
          configurable: true,
        });
      }
      navigator.mediaDevices.getUserMedia = async (constraints = {}) => {
        if (!original || constraints.video) {
          return buildMockStream();
        }
        return original(constraints);
      };
    }, { useMockCamera: browserName !== 'chromium' });
  });

  for (const fixtureName of fixtures) {
    test.describe(`${fixtureName}`, () => {
      test(`processes static fixture deterministically`, async ({ page, browserName }, testInfo) => {
        assert.ok(serverOrigin, 'server origin should exist');
        const targetUrl = `${serverOrigin}/index.html?fixture=${encodeURIComponent(fixtureName)}`;

        await test.step('navigate to scanner fixture', async () => {
          console.log(`[scanner:${fixtureName}] navigating to ${targetUrl}`);
          await page.goto(targetUrl);
          await page.waitForLoadState('networkidle');
        });

        await test.step('await OpenCV and fixture readiness', async () => {
          await page.waitForFunction(() => Boolean(window.__scannerTestHook?.getSnapshot), { timeout: 60_000 });
          await page.waitForFunction(() => {
            const events = window.__scannerTestHook?.getEvents?.() ?? [];
            return events.some((entry) => entry.event === 'opencv-ready');
          }, { timeout: 120_000 });
          await page.waitForFunction((expectedName) => {
            const events = window.__scannerTestHook?.getEvents?.() ?? [];
            return events.some((entry) => entry.event === 'fixture-loaded' && entry.detail?.name === expectedName);
          }, fixtureName, { timeout: 60_000 });
          await page.waitForFunction(() => {
            const events = window.__scannerTestHook?.getEvents?.() ?? [];
            return events.some((entry) => entry.event === 'detector-ready');
          }, { timeout: 120_000 });
        });

        const detectionHandle = await page.waitForFunction(() => {
          const snapshot = window.__scannerTestHook?.getSnapshot?.();
          if (!snapshot) return null;
          if (!snapshot.bestQuad || snapshot.bestQuad.length !== 4) return null;
          if (!snapshot.binarySize?.width || !snapshot.resultSize?.width) return null;
          return snapshot;
        }, { timeout: 60_000 });
        const detectionSnapshot = await detectionHandle.jsonValue();
        await detectionHandle.dispose();

        await test.step('validate detection snapshot', async () => {
          expect(Array.isArray(detectionSnapshot.bestQuad)).toBeTruthy();
          expect(detectionSnapshot.bestQuad).toHaveLength(4);
          const detectionSize = detectionSnapshot.detectionSize?.width
            ? detectionSnapshot.detectionSize
            : detectionSnapshot.fixtureSize;
          expect(detectionSize?.width).toBeGreaterThan(0);
          expect(detectionSize?.height).toBeGreaterThan(0);
          const detectionArea = polygonArea(detectionSnapshot.bestQuad);
          const coverage = detectionArea / (detectionSize.width * detectionSize.height);
          expect(coverage).toBeGreaterThan(0.2);
          expect(detectionSnapshot.detectionConfidence ?? 0).toBeGreaterThan(0.1);
        });

        await test.step('ensure capture is available', async () => {
          const captureButton = page.getByRole('button', { name: 'Capture & crop' });
          await expect(captureButton).toBeEnabled({ timeout: 20_000 });
        });

        await test.step('perform capture flow', async () => {
          await page.evaluate(() => window.ReceiptScanner.capture());
          await page.waitForFunction(() => {
            const events = window.__scannerTestHook?.getEvents?.() ?? [];
            return events.some((entry) => entry.event === 'capture-success');
          }, { timeout: 90_000 });
          const downloadButton = page.getByRole('button', { name: 'Download' });
          await expect(downloadButton).toBeEnabled({ timeout: 20_000 });
        });

        const [detectionSummary, binarySummary, resultSummary] = await Promise.all([
          summarizeCanvas(page.getByRole('img', { name: 'Detected quadrilateral preview' })),
          summarizeCanvas(page.getByRole('img', { name: 'Binary edge preview' })),
          summarizeCanvas(page.getByRole('img', { name: 'Cropped receipt result' })),
        ]);

        await test.step('assert canvas outputs contain content', async () => {
          for (const [label, summary] of [
            ['detection', detectionSummary],
            ['binary', binarySummary],
            ['result', resultSummary],
          ]) {
            expect(summary.width, `${label} width`).toBeGreaterThan(0);
            expect(summary.height, `${label} height`).toBeGreaterThan(0);
            expect(summary.max - summary.min, `${label} contrast`).toBeGreaterThan(5);
            expect(summary.nonZero, `${label} non-zero coverage`).toBeGreaterThan(10);
          }
        });

        const events = await page.evaluate(() => ({
          events: window.__scannerTestHook?.getEvents?.() ?? [],
          snapshot: window.__scannerTestHook?.getSnapshot?.() ?? null,
        }));

        await testInfo.attach('scanner-events', {
          body: `${JSON.stringify(events.events, null, 2)}\n`,
          contentType: 'application/json',
        });
        await testInfo.attach('scanner-snapshot', {
          body: `${JSON.stringify(events.snapshot, null, 2)}\n`,
          contentType: 'application/json',
        });

        const detectionPath = testInfo.outputPath(`${fixtureName}-detection.png`);
        const binaryPath = testInfo.outputPath(`${fixtureName}-binary.png`);
        const resultPath = testInfo.outputPath(`${fixtureName}-result.png`);

        await page.getByRole('img', { name: 'Detected quadrilateral preview' }).screenshot({ path: detectionPath });
        await page.getByRole('img', { name: 'Binary edge preview' }).screenshot({ path: binaryPath });
        await page.getByRole('img', { name: 'Cropped receipt result' }).screenshot({ path: resultPath });

        await Promise.all([
          testInfo.attach(`${fixtureName}-detection`, { path: detectionPath, contentType: 'image/png' }),
          testInfo.attach(`${fixtureName}-binary`, { path: binaryPath, contentType: 'image/png' }),
          testInfo.attach(`${fixtureName}-result`, { path: resultPath, contentType: 'image/png' }),
        ]);

        if (browserName === 'chromium') {
          const downloadButton = page.getByRole('button', { name: 'Download' });
          const download = await test.step('collect download artifact', async () => {
            const [dl] = await Promise.all([
              page.waitForEvent('download'),
              downloadButton.click(),
            ]);
            return dl;
          });
          const suggested = download.suggestedFilename();
          const savePath = testInfo.outputPath(`${fixtureName}-${suggested}`);
          await download.saveAs(savePath);
          await testInfo.attach(`${fixtureName}-download`, { path: savePath });
        }
      });
    });
  }
});
