import test from 'node:test';
import assert from 'node:assert/strict';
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

let jpegModule;
let jpegError;
try {
  jpegModule = await import('jpeg-js');
} catch (error) {
  jpegError = error;
}

const decode = jpegModule?.decode || jpegModule?.default?.decode;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const artifactsDir = path.join(__dirname, 'artifacts', 'camera-pipeline');
const y4mDir = path.join(artifactsDir, 'y4m');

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

async function collectCanvasStats(page, selector) {
  const stats = await page.evaluate((sel) => {
    const canvas = document.querySelector(sel);
    if (!canvas) {
      return null;
    }
    const width = canvas.width || 0;
    const height = canvas.height || 0;
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) {
      return { selector: sel, width, height, min: 0, max: 0, mean: 0, nonZero: 0, sampleStep: 0 };
    }
    const { data } = ctx.getImageData(0, 0, width, height);
    const pixelCount = data.length / 4;
    const sampleStep = Math.max(1, Math.floor(pixelCount / 4000));
    let min = 255;
    let max = 0;
    let total = 0;
    let count = 0;
    let nonZero = 0;
    for (let i = 0; i < pixelCount; i += sampleStep) {
      const offset = i * 4;
      const value = Math.round((data[offset] + data[offset + 1] + data[offset + 2]) / 3);
      if (value < min) min = value;
      if (value > max) max = value;
      total += value;
      if (value > 0) nonZero += 1;
      count += 1;
    }
    const mean = count ? total / count : 0;
    return { selector: sel, width, height, min, max, mean, nonZero, sampleStep };
  }, selector);
  assert.ok(stats, `Canvas ${selector} should exist`);
  return stats;
}

async function exportCanvas(page, selector, filePath) {
  const dataUrl = await page.evaluate((sel) => {
    const canvas = document.querySelector(sel);
    if (!canvas || !canvas.width || !canvas.height) return null;
    try {
      return canvas.toDataURL('image/png');
    } catch (err) {
      console.warn('toDataURL failed for', sel, err);
      return null;
    }
  }, selector);
  if (!dataUrl) return false;
  const base64 = dataUrl.split(',')[1];
  if (!base64) return false;
  const buffer = Buffer.from(base64, 'base64');
  await fs.writeFile(filePath, buffer);
  return true;
}

function clampByte(value) {
  if (Number.isNaN(value)) return 0;
  return Math.min(255, Math.max(0, Math.round(value)));
}

function createY4M(buffer) {
  if (!decode) {
    throw new Error('jpeg-js decode function is unavailable');
  }
  const decoded = decode(buffer, { useTArray: true });
  const { width: sourceWidth, height: sourceHeight, data } = decoded;
  if (!sourceWidth || !sourceHeight) {
    throw new Error('Decoded JPEG did not yield dimensions');
  }
  const width = sourceWidth % 2 === 0 ? sourceWidth : sourceWidth - 1;
  const height = sourceHeight % 2 === 0 ? sourceHeight : sourceHeight - 1;
  if (width <= 0 || height <= 0) {
    throw new Error(`Unable to derive even dimensions from decoded JPEG (${sourceWidth}x${sourceHeight})`);
  }
  if (width !== sourceWidth || height !== sourceHeight) {
    console.warn(
      `Cropping fixture from ${sourceWidth}x${sourceHeight} to ${width}x${height} for Y4M compatibility`,
    );
  }
  const frameSize = width * height;
  const chromaWidth = width / 2;
  const chromaHeight = height / 2;
  const yPlane = Buffer.alloc(frameSize);
  const uPlane = Buffer.alloc(chromaWidth * chromaHeight);
  const vPlane = Buffer.alloc(chromaWidth * chromaHeight);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const srcIndex = (y * sourceWidth + x) * 4;
      const r = data[srcIndex];
      const g = data[srcIndex + 1];
      const b = data[srcIndex + 2];
      const Y = clampByte(0.299 * r + 0.587 * g + 0.114 * b);
      yPlane[y * width + x] = Y;
    }
  }

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= height || xx >= width) continue;
          const srcIndex = (yy * sourceWidth + xx) * 4;
          rSum += data[srcIndex];
          gSum += data[srcIndex + 1];
          bSum += data[srcIndex + 2];
          count += 1;
        }
      }
      const avgR = rSum / count;
      const avgG = gSum / count;
      const avgB = bSum / count;
      const U = clampByte(-0.169 * avgR - 0.331 * avgG + 0.5 * avgB + 128);
      const V = clampByte(0.5 * avgR - 0.419 * avgG - 0.081 * avgB + 128);
      const chromaIndex = (y / 2) * chromaWidth + (x / 2);
      uPlane[chromaIndex] = U;
      vPlane[chromaIndex] = V;
    }
  }

  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A0:0 C420jpeg\n`, 'ascii');
  const frameHeader = Buffer.from('FRAME\n', 'ascii');
  return Buffer.concat([header, frameHeader, yPlane, uPlane, vPlane]);
}

async function ensureY4MFixture(fixtureName, jpegBuffer) {
  await fs.mkdir(y4mDir, { recursive: true });
  const baseName = path.parse(fixtureName).name;
  const outputPath = path.join(y4mDir, `${baseName}.y4m`);
  try {
    await fs.access(outputPath);
    return outputPath;
  } catch (err) {
    // fall through to generate
  }
  const fixturePath = path.join(__dirname, fixtureName);
  const buffer = jpegBuffer ?? await fs.readFile(fixturePath);
  const y4mBuffer = createY4M(buffer);
  await fs.writeFile(outputPath, y4mBuffer);
  return outputPath;
}

async function injectCanvasCamera(context, fixtureBuffer) {
  const dataUrl = `data:image/jpeg;base64,${fixtureBuffer.toString('base64')}`;
  await context.addInitScript(({ source }) => {
    const pending = (async () => {
      const img = new Image();
      img.src = source;
      await new Promise((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = (err) => reject(err || new Error('Failed to load fixture image'));
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let rafId = 0;
      const pump = () => {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        rafId = requestAnimationFrame(pump);
      };
      pump();
      const stream = canvas.captureStream(30);
      return {
        canvas,
        stream,
        stop: () => {
          cancelAnimationFrame(rafId);
          stream.getTracks().forEach((track) => track.stop());
        },
      };
    })();

    const originalDevices = navigator.mediaDevices;
    if (!originalDevices) {
      throw new Error('navigator.mediaDevices is not available');
    }
    const originalGetUserMedia = originalDevices.getUserMedia ? originalDevices.getUserMedia.bind(originalDevices) : null;

    navigator.mediaDevices.getUserMedia = async (constraints) => {
      try {
        const { stream } = await pending;
        return stream;
      } catch (err) {
        if (originalGetUserMedia) {
          return originalGetUserMedia(constraints);
        }
        throw err;
      }
    };

    window.__virtualCamera = {
      ready: () => pending.then(({ canvas }) => ({ width: canvas.width, height: canvas.height })),
      stop: async () => {
        try {
          const { stop } = await pending;
          stop();
        } catch (err) {
          console.warn('virtual camera stop failed', err);
        }
      },
    };
  }, { source: dataUrl });
}

async function runScenario({ t, fixtureName, variant, serverPort, fixtureBuffer, setupContext, launchArgs = [] }) {
  const artifactBase = path.join(artifactsDir, path.parse(fixtureName).name, variant);
  await fs.mkdir(artifactBase, { recursive: true });

  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: launchArgs });
  } catch (error) {
    if (error && typeof error.message === 'string' && error.message.includes('Executable')) {
      t.diagnostic('Chromium executable for Playwright is missing. Run `npx playwright install` to download browsers.');
      t.skip('Playwright Chromium browser is not installed');
      return;
    }
    throw error;
  }
  t.after(() => browser.close());

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  t.after(() => context.close());

  await context.grantPermissions(['camera'], { origin: `http://127.0.0.1:${serverPort}` });

  if (setupContext) {
    await setupContext(context, { fixtureBuffer, artifactBase });
  }

  const page = await context.newPage();
  t.after(() => page.close());

  const targetUrl = `http://127.0.0.1:${serverPort}/index.html`;
  await page.goto(targetUrl, { waitUntil: 'networkidle' });

  await page.waitForFunction(() => Boolean(window.__scannerTestHook?.getSnapshot), { timeout: 30_000 });
  await page.waitForFunction(() => {
    const events = window.__scannerTestHook?.getEvents?.() || [];
    return events.some((entry) => entry.event === 'opencv-ready');
  }, { timeout: 120_000 });

  await page.evaluate(() => window.__scannerTestHook?.clearEvents?.());

  if (variant === 'canvas-stream') {
    await page.waitForFunction(() => window.__virtualCamera?.ready?.(), { timeout: 10_000 });
  }

  await page.evaluate(() => window.ReceiptScanner?.start?.());

  await page.waitForFunction(() => {
    const events = window.__scannerTestHook?.getEvents?.() || [];
    return events.some((entry) => entry.event === 'camera-started');
  }, { timeout: 30_000 });

  const detectionHandle = await page.waitForFunction(() => {
    const snapshot = window.__scannerTestHook?.getSnapshot?.();
    if (!snapshot?.bestQuad || snapshot.bestQuad.length !== 4) return false;
    return snapshot;
  }, { timeout: 90_000 });
  const detectionSnapshot = await detectionHandle.jsonValue();
  await detectionHandle.dispose();

  assert.equal(detectionSnapshot.bestQuad.length, 4, 'Detection should provide four points');
  const detectionSize = detectionSnapshot.detectionSize?.width
    ? detectionSnapshot.detectionSize
    : detectionSnapshot.overlaySize;
  assert.ok(detectionSize?.width && detectionSize?.height, 'Detection size should be available');
  const detectionArea = polygonArea(detectionSnapshot.bestQuad);
  const coverage = detectionArea / (detectionSize.width * detectionSize.height);
  assert.ok(coverage > 0.12, `Detection coverage too small (${coverage.toFixed(3)})`);

  await page.waitForTimeout(250);
  const viewStats = await collectCanvasStats(page, '#view');
  assert.ok(viewStats.width > 0 && viewStats.height > 0, 'View canvas should have dimensions');
  assert.ok(viewStats.max - viewStats.min > 8, 'View canvas should have contrast');

  const binaryStats = await collectCanvasStats(page, '#binary');
  assert.ok(binaryStats.width > 0 && binaryStats.height > 0, 'Binary canvas should have dimensions');
  assert.ok(binaryStats.max > binaryStats.min, 'Binary canvas should not be uniformly black');
  assert.ok(binaryStats.nonZero > 50, 'Binary canvas should contain edge pixels');

  await page.waitForSelector('#btnScan:not([disabled])', { timeout: 30_000 });
  await page.evaluate(() => window.__scannerTestHook?.clearEvents?.());
  await page.click('#btnScan');

  await page.waitForFunction(() => {
    const events = window.__scannerTestHook?.getEvents?.() || [];
    return events.some((entry) => entry.event === 'capture-success');
  }, { timeout: 120_000 });

  const resultStats = await collectCanvasStats(page, '#result');
  assert.ok(resultStats.width > 0 && resultStats.height > 0, 'Result canvas should have dimensions');
  assert.ok(resultStats.max - resultStats.min > 15, 'Result canvas should have contrast');
  assert.ok(resultStats.nonZero > 50, 'Result canvas should contain content');

  await page.screenshot({ path: path.join(artifactBase, 'page.png'), fullPage: true });
  await exportCanvas(page, '#view', path.join(artifactBase, 'view.png'));
  await exportCanvas(page, '#binary', path.join(artifactBase, 'binary.png'));
  await exportCanvas(page, '#result', path.join(artifactBase, 'result.png'));

  const finalEvents = await page.evaluate(() => window.__scannerTestHook?.getEvents?.() || []);
  await fs.writeFile(
    path.join(artifactBase, 'metrics.json'),
    `${JSON.stringify({ detectionSnapshot, viewStats, binaryStats, resultStats, events: finalEvents }, null, 2)}\n`,
    'utf8',
  );

  await page.evaluate(() => window.ReceiptScanner?.stop?.());
  if (variant === 'canvas-stream') {
    await page.evaluate(() => window.__virtualCamera?.stop?.());
  }
}

const TEST_NAME = 'camera pipeline renders from virtual camera and Chromium fake device inputs';

if (playwrightError || jpegError || !decode) {
  test.skip(TEST_NAME, () => {
    if (playwrightError) {
      console.warn('Playwright is not available for camera pipeline test:', playwrightError?.message ?? playwrightError);
    }
    if (jpegError || !decode) {
      console.warn('jpeg-js is required to build fake camera Y4M fixtures:', jpegError?.message ?? jpegError ?? 'decode missing');
    }
  });
} else {
  test(TEST_NAME, { timeout: 600_000 }, async (t) => {
    await fs.mkdir(artifactsDir, { recursive: true });

    const server = createStaticServer(repoRoot);
    await new Promise((resolve) => server.listen(0, resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object' && 'port' in address, 'static server should provide a port');

    t.after(() => new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    }));

    const fixtures = await listSampleReceipts();
    assert.ok(fixtures.length > 0, 'expected at least one sample receipt image');

    for (const fixtureName of fixtures) {
      const fixturePath = path.join(__dirname, fixtureName);
      const fixtureBuffer = await fs.readFile(fixturePath);

      await t.test(`${fixtureName} via canvas stream`, { timeout: 240_000 }, async (t) => {
        await runScenario({
          t,
          fixtureName,
          variant: 'canvas-stream',
          serverPort: address.port,
          fixtureBuffer,
          setupContext: async (context) => {
            await injectCanvasCamera(context, fixtureBuffer);
          },
        });
      });

      await t.test(`${fixtureName} via fake device`, { timeout: 240_000 }, async (t) => {
        const y4mPath = await ensureY4MFixture(fixtureName, fixtureBuffer);
        await runScenario({
          t,
          fixtureName,
          variant: 'fake-device',
          serverPort: address.port,
          fixtureBuffer,
          launchArgs: [
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            `--use-file-for-fake-video-capture=${y4mPath}`,
          ],
        });
      });
    }
  });
}
