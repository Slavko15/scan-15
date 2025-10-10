const SCORING_CONSTANTS = {
  MIN_AREA_NORM: 0.015,
  MIN_FILL_RATIO: 0.55,
  MIN_DIAG_SCORE: 0.35,
  RECEIPT_ASPECT_RANGE: [1.1, 6.5],
  DEFAULT_ASPECT_RANGE: [0.5, 2.2],
  RECEIPT_TARGET_ASPECT: 2.8,
  DEFAULT_TARGET_ASPECT: 1.0,
  DEFAULT_TARGET_ASPECT_TOLERANCE: 0.5,
  AREA_WEIGHT: 1.2,
  FILL_WEIGHT: 1.0,
  ANGLE_WEIGHT: 0.8,
  DIAG_WEIGHT: 0.5,
};

function ensurePositive(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
}

function matToPoints(mat) {
  const pts = [];
  for (let r = 0; r < mat.rows; r += 1) {
    const p = mat.intPtr(r, 0);
    pts.push({ x: p[0], y: p[1] });
  }
  return pts;
}

function orientation(a, b, c) {
  const val = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (Math.abs(val) < 1e-6) return 0;
  return val > 0 ? 1 : -1;
}

function onSegment(a, b, c) {
  return (
    Math.min(a.x, c.x) <= b.x && b.x <= Math.max(a.x, c.x) &&
    Math.min(a.y, c.y) <= b.y && b.y <= Math.max(a.y, c.y)
  );
}

function segmentsIntersect(a, b, c, d) {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a, c, b)) return true;
  if (o2 === 0 && onSegment(a, d, b)) return true;
  if (o3 === 0 && onSegment(c, a, d)) return true;
  if (o4 === 0 && onSegment(c, b, d)) return true;
  return false;
}

function edgeLengths(pts) {
  const lengths = [];
  for (let i = 0; i < pts.length; i += 1) {
    const j = (i + 1) % pts.length;
    lengths.push(Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y));
  }
  return lengths;
}

function quadSane(pts) {
  if (!Array.isArray(pts) || pts.length !== 4) return false;
  if (!pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  if (segmentsIntersect(pts[0], pts[1], pts[2], pts[3])) return false;
  if (segmentsIntersect(pts[1], pts[2], pts[3], pts[0])) return false;
  const lengths = edgeLengths(pts);
  const minEdge = Math.min(...lengths);
  const maxEdge = Math.max(...lengths);
  if (minEdge < 2) return false;
  if (maxEdge / Math.max(minEdge, 1) > 8) return false;
  return true;
}

function orderQuad(pts) {
  const sum = pts.map((p) => p.x + p.y);
  const diff = pts.map((p) => p.x - p.y);
  const tl = pts[sum.indexOf(Math.min(...sum))];
  const br = pts[sum.indexOf(Math.max(...sum))];
  const tr = pts[diff.indexOf(Math.max(...diff))];
  const bl = pts[diff.indexOf(Math.min(...diff))];
  return [tl, tr, br, bl];
}

function angleStrength(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const prev = pts[(i + pts.length - 1) % pts.length];
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    if (denom === 0) return 0;
    const cos = Math.abs((v1x * v2x + v1y * v2y) / denom);
    sum += 1 - Math.min(cos, 1);
  }
  return sum / pts.length;
}

function validateQuadMetrics({ areaNorm, fillRatio, diagScore, aspect }, mode, constants) {
  if (areaNorm < constants.MIN_AREA_NORM) return false;
  if (fillRatio < constants.MIN_FILL_RATIO) return false;
  if (diagScore < constants.MIN_DIAG_SCORE) return false;
  const [minAspect, maxAspect] = mode === 'receipt'
    ? constants.RECEIPT_ASPECT_RANGE
    : constants.DEFAULT_ASPECT_RANGE;
  if (aspect < minAspect || aspect > maxAspect) return false;
  return true;
}

function scoreQuad(pts, area, dw, dh, { receiptMode = false, constants = SCORING_CONSTANTS } = {}) {
  ensurePositive(dw, 'dw');
  ensurePositive(dh, 'dh');
  ensurePositive(area, 'area');
  if (!Array.isArray(pts) || pts.length !== 4) {
    throw new Error('pts must contain four points');
  }

  const areaNorm = area / (dw * dh);
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const boundingArea = Math.max((maxX - minX) * (maxY - minY), 1);
  const fillRatio = area / boundingArea;

  const widthTop = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  const widthBot = Math.hypot(pts[2].x - pts[3].x, pts[2].y - pts[3].y);
  const heightL = Math.hypot(pts[3].x - pts[0].x, pts[3].y - pts[0].y);
  const heightR = Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y);
  const estW = Math.max(widthTop, widthBot);
  const estH = Math.max(heightL, heightR);
  const aspect = estH / Math.max(estW, 1);

  const diag1 = Math.hypot(pts[0].x - pts[2].x, pts[0].y - pts[2].y);
  const diag2 = Math.hypot(pts[1].x - pts[3].x, pts[1].y - pts[3].y);
  const diagScore = 1 - Math.min(Math.abs(diag1 - diag2) / Math.max(Math.max(diag1, diag2), 1), 1);
  const angleScore = angleStrength(pts);

  if (!validateQuadMetrics({ areaNorm, fillRatio, diagScore, aspect }, receiptMode ? 'receipt' : 'default', constants)) {
    return -Infinity;
  }

  let score = areaNorm * constants.AREA_WEIGHT + fillRatio * constants.FILL_WEIGHT + angleScore * constants.ANGLE_WEIGHT + diagScore * constants.DIAG_WEIGHT;

  if (receiptMode) {
    const targetAspect = constants.RECEIPT_TARGET_ASPECT;
    const aspectScore = 1 - Math.min(Math.abs(aspect - targetAspect) / targetAspect, 1);
    score += aspectScore;
  } else {
    const targetAspect = constants.DEFAULT_TARGET_ASPECT;
    const aspectScore = 1 - Math.min(Math.abs(aspect - targetAspect) / (targetAspect + constants.DEFAULT_TARGET_ASPECT_TOLERANCE), 1);
    score += aspectScore * 0.6;
  }

  return score;
}

export {
  SCORING_CONSTANTS,
  angleStrength,
  edgeLengths,
  matToPoints,
  onSegment,
  orderQuad,
  orientation,
  quadSane,
  scoreQuad,
  segmentsIntersect,
  validateQuadMetrics,
};
