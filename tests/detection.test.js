import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { scoreQuad, quadSane, SCORING_CONSTANTS } from '../geometry.js';

function readPngDimensions(buffer) {
  if (buffer.length < 24) {
    throw new Error('PNG buffer too small');
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const actualSignature = buffer.subarray(0, 8);
  if (!actualSignature.equals(signature)) {
    throw new Error('Invalid PNG signature');
  }
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    throw new Error('PNG missing IHDR chunk');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return { width, height };
}

test('static test image produces a valid fallback detection', async () => {
  const imageUrl = new URL('./IMG_7255.png', import.meta.url);
  const buffer = await fs.readFile(imageUrl);
  const { width, height } = readPngDimensions(buffer);
  const quad = [
    { x: 0, y: 0 },
    { x: width - 1, y: 0 },
    { x: width - 1, y: height - 1 },
    { x: 0, y: height - 1 },
  ];

  assert.equal(quadSane(quad), true);

  const area = (width - 1) * (height - 1);
  const score = scoreQuad(quad, area, width, height, {
    receiptMode: true,
    constants: SCORING_CONSTANTS,
  });

  assert.ok(Number.isFinite(score));
  assert.ok(score > 0);
});
