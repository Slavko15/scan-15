import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCORING_CONSTANTS,
  quadSane,
  scoreQuad,
  segmentsIntersect,
  validateQuadMetrics,
} from '../geometry.js';

test('quadSane rejects self-intersecting quads', () => {
  const bowTie = [
    { x: 0, y: 0 },
    { x: 5, y: 5 },
    { x: 0, y: 5 },
    { x: 5, y: 0 },
  ];
  assert.equal(quadSane(bowTie), false);
});

test('segmentsIntersect detects intersection', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 4, y: 4 };
  const c = { x: 0, y: 4 };
  const d = { x: 4, y: 0 };
  assert.equal(segmentsIntersect(a, b, c, d), true);
});

test('scoreQuad rewards well-formed receipt quads', () => {
  const quad = [
    { x: 10, y: 5 },
    { x: 30, y: 5 },
    { x: 32, y: 85 },
    { x: 8, y: 85 },
  ];
  const area = 20 * 80; // approximate contour area
  const score = scoreQuad(quad, area, 100, 140, { receiptMode: true, constants: SCORING_CONSTANTS });
  assert.ok(Number.isFinite(score));
  assert.ok(score > 0);
});

test('scoreQuad rejects quads outside allowable aspect ratios', () => {
  const quad = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 5 },
    { x: 0, y: 5 },
  ];
  const area = 40 * 5;
  const score = scoreQuad(quad, area, 80, 80, { receiptMode: false, constants: SCORING_CONSTANTS });
  assert.equal(score, -Infinity);
});

test('validateQuadMetrics enforces minimum thresholds', () => {
  const ok = validateQuadMetrics({
    areaNorm: 0.02,
    fillRatio: 0.6,
    diagScore: 0.9,
    aspect: 1.2,
  }, 'receipt', SCORING_CONSTANTS);
  assert.equal(ok, true);

  const bad = validateQuadMetrics({
    areaNorm: 0.01,
    fillRatio: 0.6,
    diagScore: 0.9,
    aspect: 1.2,
  }, 'receipt', SCORING_CONSTANTS);
  assert.equal(bad, false);
});
