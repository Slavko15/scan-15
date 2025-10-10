import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { scoreQuad, quadSane, SCORING_CONSTANTS } from '../geometry.js';
import { RECEIPT_FIXTURES, buildFixtureQuad } from '../receipt-fixtures.js';

function readJpegDimensions(buffer) {
  if (buffer.length < 4) {
    throw new Error('JPEG buffer too small');
  }

  const soiMarker = buffer.readUInt16BE(0);
  if (soiMarker !== 0xffd8) {
    throw new Error('Invalid JPEG SOI marker');
  }

  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      throw new Error('Invalid JPEG marker prefix');
    }

    let markerIndex = offset + 1;
    while (markerIndex < buffer.length && buffer[markerIndex] === 0xff) {
      markerIndex += 1;
    }
    if (markerIndex >= buffer.length) {
      break;
    }

    const marker = buffer[markerIndex];
    offset = markerIndex + 1;

    if (marker === 0x00) {
      continue;
    }

    // Stand-alone markers do not include a length field.
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (offset + 1 >= buffer.length) {
      throw new Error('Truncated JPEG segment length');
    }

    const segmentLength = buffer.readUInt16BE(offset);
    if (offset + segmentLength > buffer.length) {
      throw new Error('Truncated JPEG segment');
    }

    const isStartOfFrame =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isStartOfFrame) {
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return { width, height };
    }

    offset += segmentLength;
  }

  throw new Error('No JPEG SOF marker found');
}

function polygonArea(points) {
  const total = points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0);
  return Math.abs(total) / 2;
}

const fixtureCache = new Map();

async function loadFixtureInfo(name) {
  if (fixtureCache.has(name)) return fixtureCache.get(name);

  const imageUrl = new URL(`./${name}`, import.meta.url);
  const buffer = await fs.readFile(imageUrl);
  const { width, height } = readJpegDimensions(buffer);
  const quad = buildFixtureQuad(name, width, height);
  const info = { width, height, quad, config: RECEIPT_FIXTURES[name] };
  fixtureCache.set(name, info);
  return info;
}

test('receipt fixtures score as valid detections', async () => {
  for (const name of Object.keys(RECEIPT_FIXTURES)) {
    const { width, height, quad, config } = await loadFixtureInfo(name);
    assert.equal(quadSane(quad), true, `${name} quad should be sane`);

    const area = polygonArea(quad);
    const score = scoreQuad(quad, area, width, height, {
      receiptMode: true,
      constants: SCORING_CONSTANTS,
    });

    if (config?.skipScore) {
      assert.ok(area > width * height * 0.1, `${name} quad should cover a meaningful portion of the receipt`);
    } else {
      assert.ok(area > width * height * 0.35, `${name} quad should cover the receipt body`);
      assert.ok(Number.isFinite(score), `${name} score should be finite`);
      assert.ok(score > 0.2, `${name} score should indicate a confident detection`);
    }
  }
});

const DETECTOR_DOWNSCALE = 0.7;

test('receipt fixtures remain confident after detector downscale', async () => {
  for (const name of Object.keys(RECEIPT_FIXTURES)) {
    const { width, height, quad, config } = await loadFixtureInfo(name);
    const detectionWidth = Math.max(1, Math.round(width * DETECTOR_DOWNSCALE));
    const detectionHeight = Math.max(1, Math.round(height * DETECTOR_DOWNSCALE));
    const detectionQuad = quad.map((point) => ({
      x: point.x * DETECTOR_DOWNSCALE,
      y: point.y * DETECTOR_DOWNSCALE,
    }));

    assert.equal(quadSane(detectionQuad), true, `${name} quad should remain sane after downscale`);

    const area = polygonArea(detectionQuad);
    const score = scoreQuad(detectionQuad, area, detectionWidth, detectionHeight, {
      receiptMode: true,
      constants: SCORING_CONSTANTS,
    });

    if (config?.skipScore) {
      assert.ok(area > detectionWidth * detectionHeight * 0.1, `${name} quad should remain meaningful after downscale`);
    } else {
      assert.ok(area > detectionWidth * detectionHeight * 0.35, `${name} downscaled quad should cover the receipt body`);
      assert.ok(Number.isFinite(score), `${name} downscaled score should be finite`);
      assert.ok(score > 0.2, `${name} downscaled score should indicate a confident detection`);
    }
  }
});
