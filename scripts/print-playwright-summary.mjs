import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const reportRoot = path.resolve(__dirname, '..', 'playwright-report');
const reportHtmlPath = path.join(reportRoot, 'index.html');

async function readReportZipBase64(htmlPath) {
  try {
    const html = await fs.readFile(htmlPath, 'utf8');
    const match = html.match(/<script id="playwrightReportBase64"[^>]*>data:application\/zip;base64,([\s\S]*?)<\/script>/);
    if (!match) return null;
    const base64 = match[1].replace(/\s+/g, '');
    return Buffer.from(base64, 'base64');
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.error('[playwright-summary] Failed to read HTML report:', error.message || error);
    }
    return null;
  }
}

async function extractReportJson(zipBuffer) {
  if (!zipBuffer) return null;
  const { yauzl } = await import('playwright-core/lib/zipBundle');
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (err, zipFile) => {
      if (err) {
        reject(err);
        return;
      }
      let resolved = false;
      const closeAndResolve = (value) => {
        if (resolved) return;
        resolved = true;
        try {
          zipFile.close();
        } catch (closeErr) {
          // ignore close errors
        }
        resolve(value);
      };
      zipFile.readEntry();
      zipFile.on('entry', (entry) => {
        if (entry.fileName !== 'report.json') {
          zipFile.readEntry();
          return;
        }
        zipFile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr) {
            closeAndResolve(null);
            return;
          }
          const chunks = [];
          stream.on('data', (chunk) => chunks.push(chunk));
          stream.on('error', () => closeAndResolve(null));
          stream.on('end', () => {
            const json = Buffer.concat(chunks).toString('utf8');
            closeAndResolve(json);
          });
        });
      });
      zipFile.on('end', () => closeAndResolve(null));
      zipFile.on('error', () => closeAndResolve(null));
    });
  });
}

function collectFailures(report) {
  const failures = [];
  if (!report?.files) return failures;
  for (const fileSummary of report.files) {
    const fileName = fileSummary.fileName || fileSummary.fileId || 'unknown';
    for (const test of fileSummary.tests || []) {
      if (test.outcome !== 'unexpected' && test.outcome !== 'flaky') continue;
      const titleParts = [...(test.path || []), test.title].filter(Boolean);
      const location = test.location ? `${test.location.file}:${test.location.line}` : fileName;
      failures.push({
        project: test.projectName || 'unknown',
        title: titleParts.join(' › '),
        outcome: test.outcome,
        location,
        duration: typeof test.duration === 'number' ? test.duration : null,
      });
    }
  }
  return failures;
}

async function main() {
  const zipBuffer = await readReportZipBase64(reportHtmlPath);
  if (!zipBuffer) {
    console.warn('[playwright-summary] No Playwright HTML report found.');
    return;
  }
  const jsonText = await extractReportJson(zipBuffer);
  if (!jsonText) {
    console.warn('[playwright-summary] Unable to extract report summary.');
    return;
  }
  let report;
  try {
    report = JSON.parse(jsonText);
  } catch (error) {
    console.error('[playwright-summary] Failed to parse report JSON:', error.message || error);
    return;
  }
  const failures = collectFailures(report);
  if (!failures.length) {
    console.log('[playwright-summary] All reported tests passed.');
    return;
  }
  console.log('[playwright-summary] Failing or flaky tests:');
  for (const failure of failures) {
    const durationText = failure.duration != null ? ` (${failure.duration}ms)` : '';
    const marker = failure.outcome === 'flaky' ? '⚠️' : '❌';
    console.log(`  ${marker} [${failure.project}] ${failure.title}${durationText}`);
    console.log(`      at ${failure.location}`);
  }
}

main().catch((error) => {
  console.error('[playwright-summary] Unexpected error:', error.message || error);
  process.exitCode = 1;
});
