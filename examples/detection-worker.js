/**
 * Detection Worker - Offload document detection to background thread
 * Priority: P0 - Critical for 60 FPS UI performance
 * 
 * Usage:
 *   const worker = new Worker('detection-worker.js', { type: 'module' });
 *   worker.postMessage({ cmd: 'detect', imageData, width, height });
 *   worker.onmessage = (e) => { handleDetection(e.data); };
 */

// Load OpenCV.js in worker context
importScripts('https://docs.opencv.org/4.x/opencv.js');

// Worker state
let cvReady = false;
let processingFrame = false;

// Configuration (sync with main thread)
const config = {
  DOWNSCALE: 0.75,
  CANNY_LOWER_MULT: 0.66,
  CANNY_UPPER_MULT: 1.33,
  CANNY_MIN_GAP: 20,
  CANNY_MAX: 240,
  POLY_APPROX_EPSILON: 0.02,
  MIN_CONTOUR_AREA: 10,
  RECEIPT_MODE: true,
  MIN_RECEIPT_AR: 1.2,
  MAX_RECEIPT_AR: 6.0
};

// Wait for OpenCV to initialize
cv.onRuntimeInitialized = () => {
  cvReady = true;
  self.postMessage({ type: 'ready' });
};

// Message handler
self.onmessage = function(e) {
  const { cmd, imageData, width, height, config: newConfig } = e.data;
  
  if (cmd === 'updateConfig') {
    Object.assign(config, newConfig);
    return;
  }
  
  if (cmd === 'detect') {
    if (!cvReady) {
      self.postMessage({ 
        type: 'error', 
        message: 'OpenCV not ready' 
      });
      return;
    }
    
    if (processingFrame) {
      // Skip frame if still processing
      self.postMessage({ type: 'skipped' });
      return;
    }
    
    processingFrame = true;
    const startTime = performance.now();
    
    try {
      const result = detectDocument(imageData, width, height);
      const processingTime = performance.now() - startTime;
      
      self.postMessage({
        type: 'detection',
        ...result,
        processingTime
      });
    } catch (error) {
      self.postMessage({
        type: 'error',
        message: error.message,
        stack: error.stack
      });
    } finally {
      processingFrame = false;
    }
  }
};

/**
 * Main detection function - runs in worker thread
 */
function detectDocument(imageData, width, height) {
  const dw = Math.max(160, Math.floor(width * config.DOWNSCALE));
  const dh = Math.max(160, Math.floor(height * config.DOWNSCALE));
  
  // Create mats
  const src = new cv.Mat(height, width, cv.CV_8UC4);
  const small = new cv.Mat(dh, dw, cv.CV_8UC4);
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const edges = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  
  const matsToRelease = [src, small, gray, blur, edges, kernel];
  
  try {
    // Load image data
    src.data.set(new Uint8Array(imageData));
    
    // Downscale for speed
    cv.resize(src, small, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);
    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    
    // Adaptive Canny thresholds
    const median = computeMedian(blur);
    const lowerGuess = Math.round(median * config.CANNY_LOWER_MULT);
    const upperGuess = Math.round(median * config.CANNY_UPPER_MULT);
    let lower = Math.max(config.CANNY_MIN_GAP, Math.min(lowerGuess, upperGuess - 5));
    let upper = Math.min(config.CANNY_MAX, Math.max(upperGuess, lower + config.CANNY_MIN_GAP));
    
    if (upper <= lower) {
      upper = Math.min(config.CANNY_MAX, lower + config.CANNY_MIN_GAP + 10);
    }
    
    // Edge detection
    cv.Canny(blur, edges, lower, upper, 3, false);
    
    // Morphological closing
    cv.dilate(edges, edges, kernel);
    cv.erode(edges, edges, kernel);
    
    // Generate edge preview (for debugging/UI)
    const edgesRGBA = new cv.Mat();
    cv.cvtColor(edges, edgesRGBA, cv.COLOR_GRAY2RGBA);
    const edgePreview = new Uint8ClampedArray(edgesRGBA.data);
    edgesRGBA.delete();
    
    // Find contours and best quad
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    
    let bestQuad = null;
    let bestScore = -Infinity;
    let bestArea = 0;
    
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      
      cv.approxPolyDP(cnt, approx, config.POLY_APPROX_EPSILON * peri, true);
      
      try {
        if (approx.rows === 4) {
          const area = cv.contourArea(approx);
          
          if (area > config.MIN_CONTOUR_AREA) {
            const pts = matToPoints(approx);
            const ordered = orderQuad(pts);
            
            if (quadSane(ordered)) {
              const score = scoreQuad(ordered, area, dw, dh, config.RECEIPT_MODE);
              
              if (score > bestScore) {
                bestScore = score;
                bestArea = area;
                
                // Refine corners
                const refined = refineCorners(gray, ordered);
                
                // Scale back to original resolution
                const scaleX = width / dw;
                const scaleY = height / dh;
                bestQuad = refined.map(p => ({
                  x: p.x * scaleX,
                  y: p.y * scaleY
                }));
              }
            }
          }
        }
      } finally {
        approx.delete();
        cnt.delete();
      }
    }
    
    contours.delete();
    hierarchy.delete();
    
    // Check aspect ratio for receipt mode
    let valid = false;
    let confidence = 0;
    
    if (bestQuad) {
      const ordered = orderQuad(bestQuad);
      const wTop = Math.hypot(ordered[1].x - ordered[0].x, ordered[1].y - ordered[0].y);
      const wBot = Math.hypot(ordered[2].x - ordered[3].x, ordered[2].y - ordered[3].y);
      const hL = Math.hypot(ordered[3].x - ordered[0].x, ordered[3].y - ordered[0].y);
      const hR = Math.hypot(ordered[2].x - ordered[1].x, ordered[2].y - ordered[1].y);
      const estW = Math.max(wTop, wBot);
      const estH = Math.max(hL, hR);
      const ar = estH / Math.max(1, estW);
      
      if (config.RECEIPT_MODE) {
        valid = ar >= config.MIN_RECEIPT_AR && ar <= config.MAX_RECEIPT_AR;
      } else {
        valid = true;
      }
      
      // Compute confidence (normalized score)
      const maxPossibleScore = 5.0; // Approximate max from scoring function
      confidence = Math.min(bestScore / maxPossibleScore, 1.0);
    }
    
    return {
      quad: bestQuad,
      valid,
      score: bestScore,
      confidence,
      area: bestArea,
      edgePreview: edgePreview,
      edgePreviewWidth: dw,
      edgePreviewHeight: dh
    };
    
  } finally {
    matsToRelease.forEach(mat => {
      if (mat && typeof mat.delete === 'function') {
        mat.delete();
      }
    });
  }
}

/**
 * Utility functions (imported from geometry.js logic)
 */

function computeMedian(mat) {
  const hist = new Uint32Array(256);
  const data = mat.data;
  if (!data || !data.length) return 128;
  
  for (let i = 0; i < data.length; i++) {
    hist[data[i]]++;
  }
  
  const total = data.length;
  const half = total >> 1;
  let accum = 0;
  
  for (let i = 0; i < 256; i++) {
    accum += hist[i];
    if (accum >= half) return i;
  }
  
  return 128;
}

function matToPoints(mat) {
  const pts = [];
  for (let r = 0; r < mat.rows; r++) {
    const p = mat.intPtr(r, 0);
    pts.push({ x: p[0], y: p[1] });
  }
  return pts;
}

function orderQuad(pts) {
  const sum = pts.map(p => p.x + p.y);
  const diff = pts.map(p => p.x - p.y);
  const tl = pts[sum.indexOf(Math.min(...sum))];
  const br = pts[sum.indexOf(Math.max(...sum))];
  const tr = pts[diff.indexOf(Math.max(...diff))];
  const bl = pts[diff.indexOf(Math.min(...diff))];
  return [tl, tr, br, bl];
}

function quadSane(pts) {
  if (!Array.isArray(pts) || pts.length !== 4) return false;
  if (!pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  
  // Check for self-intersection
  if (segmentsIntersect(pts[0], pts[1], pts[2], pts[3])) return false;
  if (segmentsIntersect(pts[1], pts[2], pts[3], pts[0])) return false;
  
  // Check edge length ratios
  const lengths = edgeLengths(pts);
  const minEdge = Math.min(...lengths);
  const maxEdge = Math.max(...lengths);
  
  if (minEdge < 2) return false;
  if (maxEdge / Math.max(minEdge, 1) > 8) return false;
  
  return true;
}

function edgeLengths(pts) {
  const lengths = [];
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    lengths.push(Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y));
  }
  return lengths;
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

function scoreQuad(pts, area, dw, dh, receiptMode) {
  const areaNorm = area / (dw * dh);
  
  const minX = Math.min(...pts.map(p => p.x));
  const maxX = Math.max(...pts.map(p => p.x));
  const minY = Math.min(...pts.map(p => p.y));
  const maxY = Math.max(...pts.map(p => p.y));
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
  
  // Basic validation
  if (areaNorm < 0.015 || fillRatio < 0.55 || diagScore < 0.35) {
    return -Infinity;
  }
  
  let score = areaNorm * 1.2 + fillRatio * 1.0 + angleScore * 0.8 + diagScore * 0.5;
  
  if (receiptMode) {
    const targetAspect = 2.8;
    const aspectScore = 1 - Math.min(Math.abs(aspect - targetAspect) / targetAspect, 1);
    score += aspectScore;
  }
  
  return score;
}

function angleStrength(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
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

function refineCorners(gray, pts) {
  try {
    const arr = new Float32Array(pts.length * 2);
    for (let i = 0; i < pts.length; i++) {
      arr[i * 2] = pts[i].x;
      arr[i * 2 + 1] = pts[i].y;
    }
    
    const corners = cv.matFromArray(pts.length, 1, cv.CV_32FC2, arr);
    const term = new cv.TermCriteria(
      cv.TermCriteria_EPS + cv.TermCriteria_MAX_ITER,
      30,
      0.05
    );
    
    cv.cornerSubPix(
      gray,
      corners,
      new cv.Size(5, 5),
      new cv.Size(-1, -1),
      term
    );
    
    const data = corners.data32F;
    const refined = [];
    
    for (let i = 0; i < pts.length; i++) {
      refined.push({
        x: data[i * 2],
        y: data[i * 2 + 1]
      });
    }
    
    corners.delete();
    return refined;
  } catch (e) {
    return pts;
  }
}
