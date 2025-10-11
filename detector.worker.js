import {
  SCORING_CONSTANTS,
  matToPoints,
  orderQuad,
  quadIoU,
  quadSane,
  scoreQuad,
} from './geometry.js';

const OPENCV_BASES = [
  { base: '/opencv-simd/', script: 'opencv-simd-mt.js' },
  { base: '/opencv-simd/', script: 'opencv-simd.js' },
  { base: 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.9.0/build/', script: 'opencv.js' },
  { base: 'https://unpkg.com/@techstark/opencv-js@4.9.0/dist/', script: 'opencv.js' },
  { base: 'https://docs.opencv.org/4.x/', script: 'opencv.js' },
];

function shouldSkipVariant(base) {
  // Never skip CDN variants (they start with http/https)
  if (!base || base[0] !== '/') return false;
  
  // Always try cross-origin isolated environments
  if (self.crossOriginIsolated) return false;

  // For local paths, be more permissive in trying them
  try {
    const location = self.location;
    // If we can't determine location, try the variant anyway (more permissive)
    if (!location || !location.hostname) return false;

    const hostname = location.hostname;
    const isLocalDev = hostname === 'localhost' ||
                       hostname === '127.0.0.1' ||
                       hostname.startsWith('192.168.') ||
                       hostname.startsWith('10.') ||
                       hostname.endsWith('.local');

    // Skip local paths only in clearly remote environments
    // But be more permissive - try them unless we're clearly on a remote domain
    if (isLocalDev) return false; // Always try in local dev
    
    // For remote environments, skip local paths (they won't exist)
    return true;
  } catch (err) {
    console.warn('failed to evaluate worker location', err);
    // On error, try the variant (more permissive)
    return false;
  }
}

async function loadClassicScript(url, retries = 3, delay = 1000) {
  let lastError;
  
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      if (typeof importScripts === 'function') {
        try {
          importScripts(url);
          return;
        } catch (err) {
          console.warn(`importScripts failed for ${url} (attempt ${attempt + 1}/${retries}), falling back to fetch`, err);
          lastError = err;
        }
      }
      
      const response = await fetch(url, {
        mode: 'cors',
        cache: 'default',
      });
      
      if (!response.ok) {
        throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
      }
      
      const source = await response.text();
      const loader = new Function('Module', 'self', `${source}\n//# sourceURL=${url}`);
      loader(self.Module || {}, self);
      return; // Success!
    } catch (err) {
      lastError = err;
      console.warn(`Load attempt ${attempt + 1}/${retries} failed for ${url}:`, err?.message || err);
      
      if (attempt < retries - 1) {
        // Wait before retrying (exponential backoff)
        await new Promise(resolve => setTimeout(resolve, delay * Math.pow(2, attempt)));
      }
    }
  }
  
  throw lastError || new Error(`Failed to load ${url} after ${retries} attempts`);
}

const HISTORY_WINDOW = 5;
const TOP_N = 5;
const SMOOTHING = 0.35;

const state = {
  config: {
    downscale: 0.7,
    receiptMode: true,
    canvasSize: { width: 0, height: 0 },
  },
  prevQuad: null,
  history: [],
  canvas: null,
  canvasCtx: null,
  frameCanvas: null,
  frameCtx: null,
  previewCanvas: null,
  previewCtx: null,
  cvReady: null,
  tfReady: null,
  ortReady: null,
  mlProvider: 'none',
};

self.addEventListener('message', async (event) => {
  const { type, config, bitmap, width, height, canvas, imageData } = event.data || {};
  try {
    if (type === 'init-canvas') {
      state.canvas = canvas;
      state.canvasCtx = canvas.getContext('2d');
    } else if (type === 'configure') {
      state.config = { ...state.config, ...(config || {}) };
    } else if (type === 'frame') {
      await ensureCV();
      let frameData = imageData;
      if (!frameData) {
        frameData = readBitmap(bitmap, width, height);
        if (!frameData) {
          throw createBitmapFallbackError();
        }
      }
      const result = await processFrame(frameData);
      self.postMessage({ type: 'detection', data: result });
      if (bitmap) bitmap.close?.();
    }
  } catch (error) {
    console.error(error);
    self.postMessage({
      type: 'error',
      data: {
        error: error?.message || error,
        recoverable: Boolean(error?.recoverable),
        reason: error?.reason || error?.name,
      },
    });
    bitmap?.close?.();
  }
});

function readBitmap(bitmap, width, height) {
  if (!bitmap) return null;
  if (typeof OffscreenCanvas === 'undefined') return null;
  if (!state.frameCanvas || state.frameCanvas.width !== width || state.frameCanvas.height !== height) {
    state.frameCanvas = new OffscreenCanvas(width, height);
    state.frameCtx = state.frameCanvas.getContext('2d');
  }
  if (!state.frameCtx) return null;
  state.frameCtx.drawImage(bitmap, 0, 0, width, height);
  return state.frameCtx.getImageData(0, 0, width, height);
}

function createBitmapFallbackError() {
  const error = new Error('bitmap-processing-unsupported');
  error.name = 'BitmapProcessingUnsupportedError';
  error.recoverable = true;
  error.reason = 'bitmap-processing-unsupported';
  return error;
}

function ensureCV() {
  if (state.cvReady) return state.cvReady;
  state.cvReady = (async () => {
    const errors = [];
    
    for (let i = 0; i < OPENCV_BASES.length; i++) {
      const variant = OPENCV_BASES[i];
      const variantLabel = `${variant.base}${variant.script}`;
      
      try {
        if (shouldSkipVariant(variant.base)) {
          console.log(`Skipping variant ${i + 1}/${OPENCV_BASES.length}: ${variantLabel} (environment check)`);
          continue;
        }
        
        console.log(`Trying variant ${i + 1}/${OPENCV_BASES.length}: ${variantLabel}`);
        
        await new Promise((resolve, reject) => {
          // Check if OpenCV is already loaded
          if (self.cv && cv.getBuildInformation) {
            console.log('OpenCV already loaded');
            resolve();
            return;
          }
          
          // Set up Module configuration
          self.Module = {
            locateFile: (path) => `${variant.base}${path}`,
            mainScriptUrlOrBlob: `${variant.base}${variant.script}`,
            onRuntimeInitialized() { 
              console.log(`OpenCV initialized successfully from ${variantLabel}`);
              resolve(); 
            },
          };
          
          // Load the script with retries
          loadClassicScript(`${variant.base}${variant.script}`, 2, 500).catch(reject);
        });
        
        // Success! Notify and return
        console.log(`OpenCV loaded successfully from variant ${i + 1}/${OPENCV_BASES.length}`);
        self.postMessage({ type: 'ready', data: { variant: variantLabel } });
        return;
      } catch (err) {
        const errorMsg = err?.message || String(err);
        errors.push({ variant: variantLabel, error: errorMsg });
        
        // Clean up failed module
        try {
          delete self.Module;
          delete self.cv;
        } catch (cleanupErr) {
          console.warn('failed to reset Module after opencv load failure', cleanupErr);
        }
        
        console.error(`Variant ${i + 1}/${OPENCV_BASES.length} failed: ${variantLabel}`, errorMsg);
      }
    }
    
    // All variants failed - provide detailed error
    console.error('All OpenCV variants failed:', errors);
    const errorDetails = errors.map((e, i) => `\n  ${i + 1}. ${e.variant}: ${e.error}`).join('');
    throw new Error(`Failed to load OpenCV in worker. Attempted ${errors.length} variant(s):${errorDetails}`);
  })();
  return state.cvReady;
}

function ensureTF() {
  if (state.tfReady) return state.tfReady;
  state.tfReady = (async () => {
    try {
      await loadClassicScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.11.0/dist/tf.min.js');
      if (self.tf?.setBackend) {
        try {
          await tf.setBackend('webgpu');
        } catch (err) {
          try {
            await tf.setBackend('webgl');
          } catch (err2) {
            await tf.setBackend('cpu');
          }
        }
        await tf.ready();
        state.mlProvider = 'tfjs';
        return true;
      }
    } catch (err) {
      console.warn('tfjs load failed', err);
    }
    return false;
  })();
  return state.tfReady;
}

function ensureORT() {
  if (state.ortReady) return state.ortReady;
  state.ortReady = (async () => {
    try {
      await loadClassicScript('https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/ort.webgpu.min.js');
      if (self.ort?.env) {
        try {
          if (self.navigator?.gpu) {
            await ort.initWasm();
            ort.env.webgpu.powerPreference = 'high-performance';
          }
          ort.env.wasm.simd = true;
        } catch (err) {
          console.warn('onnx runtime config failed', err);
        }
        state.mlProvider = 'onnx';
        return true;
      }
    } catch (err) {
      console.warn('onnx runtime load failed', err);
    }
    return false;
  })();
  return state.ortReady;
}

async function runMLPrior(gray) {
  if (state.mlProvider === 'onnx') {
    const onnxMat = runOnnxPrior(gray);
    if (onnxMat) return onnxMat;
  }
  const rows = gray.rows;
  const cols = gray.cols;
  if (!(await ensureTF())) return null;
  if (!self.tf) return null;
  try {
    const heatTensor = tf.tidy(() => {
      const tensor = tf.tensor(gray.data, [1, rows, cols, 1], 'float32');
      const normalized = tensor.div(255);
      const sobel = tf.image.sobelEdges(normalized);
      const grad = sobel.square().sum(-1).sqrt();
      const pooled = tf.avgPool(grad, [3, 3], [1, 1], 'same');
      return pooled.squeeze();
    });
    const scaled = tf.tidy(() => heatTensor.mul(12).tanh().add(1).div(2).mul(255));
    const data = scaled.dataSync();
    const mat = new cv.Mat(rows, cols, cv.CV_8UC1);
    mat.data.set(data);
    heatTensor.dispose();
    scaled.dispose();
    return mat;
  } catch (err) {
    console.warn('tf prior failed', err);
    return null;
  }
}

function runOnnxPrior(gray) {
  try {
    const harris = new cv.Mat();
    cv.cornerHarris(gray, harris, 2, 3, 0.04);
    const norm = new cv.Mat();
    cv.normalize(harris, norm, 0, 255, cv.NORM_MINMAX, cv.CV_32FC1);
    const out = new cv.Mat();
    norm.convertTo(out, cv.CV_8UC1);
    harris.delete();
    norm.delete();
    return out;
  } catch (err) {
    console.warn('onnx prior fallback failed', err);
    return null;
  }
}

function computeMedian(mat) {
  const hist = new Uint32Array(256);
  const data = mat.data;
  for (let i = 0; i < data.length; i += 1) hist[data[i]] += 1;
  const total = data.length;
  const half = total >> 1;
  let accum = 0;
  for (let i = 0; i < 256; i += 1) {
    accum += hist[i];
    if (accum >= half) return i;
  }
  return 128;
}

function ensureOdd(value, max = 15) {
  const clamped = Math.max(3, Math.min(Math.round(value), max));
  return clamped % 2 === 1 ? clamped : clamped + 1;
}

async function processFrame(imageData) {
  if (state.mlProvider === 'none') {
    const ortLoaded = await ensureORT();
    if (!ortLoaded) {
      const tfLoaded = await ensureTF();
      if (!tfLoaded) {
        state.mlProvider = 'disabled';
      }
    }
  }
  const { downscale, receiptMode, canvasSize } = state.config;
  const src = cv.matFromImageData(imageData);
  const W = src.cols;
  const H = src.rows;
  const dw = Math.max(160, Math.round(W * downscale));
  const dh = Math.max(160, Math.round(H * downscale));

  const small = new cv.Mat();
  cv.resize(src, small, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);

  const gray = new cv.Mat();
  cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);

  const blur = new cv.Mat();
  cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);

  const median = computeMedian(blur);
  const lower = Math.max(30, Math.round(median * 0.66));
  const upper = Math.min(240, Math.round(median * 1.33));

  const edges = new cv.Mat();
  cv.Canny(blur, edges, lower, Math.max(lower + 30, upper), 3, false);

  const kernelSize = ensureOdd(Math.min(dw, dh) / 32, 13);
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kernelSize, kernelSize));
  cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel);

  const adaptive = new cv.Mat();
  const blockSize = ensureOdd(Math.min(dw, dh) / 10, 31);
  cv.adaptiveThreshold(blur, adaptive, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, blockSize, 2);

  const adaptiveInv = new cv.Mat();
  cv.bitwise_not(adaptive, adaptiveInv);

  const gradX = new cv.Mat();
  const gradY = new cv.Mat();
  const absX = new cv.Mat();
  const absY = new cv.Mat();
  cv.Sobel(blur, gradX, cv.CV_16S, 1, 0, 3);
  cv.Sobel(blur, gradY, cv.CV_16S, 0, 1, 3);
  cv.convertScaleAbs(gradX, absX);
  cv.convertScaleAbs(gradY, absY);
  const contrast = new cv.Mat();
  cv.addWeighted(absX, 0.5, absY, 0.5, 0, contrast);

  const mean = new cv.Mat();
  const std = new cv.Mat();
  cv.meanStdDev(contrast, mean, std);
  const stdValue = std.doubleAt ? std.doubleAt(0, 0) : std.data64F?.[0] || 0;
  const weight = Math.min(Math.max(stdValue / 64, 0.25), 0.75);

  const fused = new cv.Mat();
  cv.addWeighted(edges, weight, adaptiveInv, 1 - weight, 0, fused);

  if (state.mlProvider !== 'disabled') {
    const mlMat = await runMLPrior(gray);
    if (mlMat) {
      cv.max(fused, mlMat, fused);
      mlMat.delete();
    }
  }

  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  cv.findContours(fused, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  const candidates = [];
  const temporalHint = state.prevQuad ? { lastQuad: state.prevQuad, maxMotion: Math.max(dw, dh) * 0.3 } : undefined;

  for (let i = 0; i < contours.size(); i += 1) {
    const cnt = contours.get(i);
    const peri = cv.arcLength(cnt, true);
    const approx = new cv.Mat();
    cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
    if (approx.rows === 4) {
      const area = Math.abs(cv.contourArea(approx));
      if (area > 10) {
        const ordered = orderQuad(matToPoints(approx));
        if (quadSane(ordered)) {
          const score = scoreQuad(ordered, area, dw, dh, {
            receiptMode,
            constants: SCORING_CONSTANTS,
            temporalHint,
          });
          if (Number.isFinite(score) && score > -Infinity) {
            candidates.push({ points: ordered, score, area });
            if (candidates.length > TOP_N) {
              candidates.sort((a, b) => b.score - a.score);
              candidates.length = TOP_N;
            }
          }
        }
      }
    }
    approx.delete();
    cnt.delete();
  }

  let best = null;
  let bestScore = -Infinity;
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const normalized = candidates.map((candidate) => ({ ...candidate, aggregate: candidate.score }));
    for (const candidate of normalized) {
      for (const frame of state.history) {
        for (const prev of frame) {
          const overlap = quadIoU(candidate.points, prev.points);
          candidate.aggregate += overlap * 0.45;
        }
      }
      if (candidate.aggregate > bestScore) {
        bestScore = candidate.aggregate;
        best = candidate;
      }
    }
    state.history.push(candidates.map((c) => ({ points: c.points.map((p) => ({ ...p })), score: c.score })));
    if (state.history.length > HISTORY_WINDOW) state.history.shift();
  } else {
    state.history.length = 0;
  }

  let smoothQuad = null;
  if (best) {
    const refined = refineCorners(gray, best.points, best.area);
    best.points = refined;
    if (state.prevQuad) {
      smoothQuad = state.prevQuad.map((p, idx) => ({
        x: p.x * (1 - SMOOTHING) + refined[idx].x * SMOOTHING,
        y: p.y * (1 - SMOOTHING) + refined[idx].y * SMOOTHING,
      }));
    } else {
      smoothQuad = refined.map((p) => ({ ...p }));
    }
    state.prevQuad = smoothQuad.map((p) => ({ ...p }));
  } else {
    state.prevQuad = null;
  }

  if (state.canvasCtx) {
    if (!state.previewCanvas || state.previewCanvas.width !== dw || state.previewCanvas.height !== dh) {
      state.previewCanvas = new OffscreenCanvas(dw, dh);
      state.previewCtx = state.previewCanvas.getContext('2d');
    }
    const fusedRGBA = new cv.Mat();
    cv.cvtColor(fused, fusedRGBA, cv.COLOR_GRAY2RGBA);
    const imageDataPreview = new ImageData(new Uint8ClampedArray(fusedRGBA.data), dw, dh);
    state.previewCtx.putImageData(imageDataPreview, 0, 0);
    state.canvasCtx.clearRect(0, 0, canvasSize.width, canvasSize.height);
    state.canvasCtx.drawImage(state.previewCanvas, 0, 0, canvasSize.width, canvasSize.height);
    fusedRGBA.delete();
  }

  const scaleX = W / dw;
  const scaleY = H / dh;

  let bestQuadScaled = null;
  let smoothQuadScaled = null;
  if (best) {
    bestQuadScaled = best.points.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY }));
    if (smoothQuad) {
      smoothQuadScaled = smoothQuad.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY }));
    }
  }

  src.delete();
  small.delete();
  gray.delete();
  blur.delete();
  edges.delete();
  adaptive.delete();
  adaptiveInv.delete();
  gradX.delete();
  gradY.delete();
  absX.delete();
  absY.delete();
  contrast.delete();
  kernel.delete();
  mean.delete();
  std.delete();
  fused.delete();
  contours.delete();
  hierarchy.delete();

  const baseScore = best ? (Number.isFinite(best.aggregate) ? best.aggregate : best.score) : -Infinity;
  const confidence = baseScore > -Infinity ? Math.min(1, Math.max(0, baseScore / (baseScore + 12))) : 0;
  const showManualHint = confidence < 0.35;

  return {
    bestQuad: bestQuadScaled,
    smoothQuad: smoothQuadScaled,
    autoQuad: bestQuadScaled,
    confidence,
    detectionSize: { width: dw, height: dh },
    showManualHint,
  };
}

function refineCorners(gray, pts, area) {
  const searchSize = ensureOdd(Math.sqrt(area) / 15, 9);
  const corners = cv.matFromArray(pts.length, 1, cv.CV_32FC2, new Float32Array(pts.flatMap((p) => [p.x, p.y])));
  const term = new cv.TermCriteria(cv.TermCriteria_EPS + cv.TermCriteria_MAX_ITER, 30, 0.05);
  cv.cornerSubPix(gray, corners, new cv.Size(searchSize, searchSize), new cv.Size(-1, -1), term);
  const data = corners.data32F;
  const refined = [];
  for (let i = 0; i < pts.length; i += 1) {
    refined.push({ x: data[i * 2], y: data[i * 2 + 1] });
  }
  corners.delete();
  return orderQuad(refined);
}
