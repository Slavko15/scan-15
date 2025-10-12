const OPENCV_CDN = "https://docs.opencv.org/4.x/";
const ORT_CDN = "https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/";

const PROCESS_WIDTH = 640;
const LOSS_THRESHOLD = 6;
const QUAD_HISTORY_LIMIT = 6;
const QUAD_RESET_MOVEMENT_PX = 120;
const QUAD_RESET_AREA_RATIO = 0.45;
const QUAD_STABILITY_WINDOW = 4;
const QUAD_STABILITY_THRESHOLD = 22;
const QUAD_MIN_AREA_RATIO = 0.12;
const QUAD_MAX_AREA_RATIO = 0.95;
const QUAD_MIN_RECTANGULARITY = 0.75;
const QUAD_ASPECT_MIN = 0.6;
const QUAD_ASPECT_MAX = 1.8;
const QUAD_APPROX_EPSILON = 0.02;
const QUAD_READY_FRAMES = 5;
const QUAD_READY_IOU = 0.85;
const AUTO_CAPTURE_HOLD_MS = 650;
const AUTO_CAPTURE_TIMEOUT_MS = 2200;

let cvReady = false;
let ortReady = false;
let modelSession = null;
let modelConfig = null;
let detectCanvas = null;
let detectCtx = null;
let mlCanvas = null;
let mlCtx = null;
let videoSize = { width: 0, height: 0 };
let useML = true;
let workerBusy = false;
let lastFrameTime = performance.now();
let fpsWindow = [];
let quadHistory = [];
let smoothedQuad = null;
let quadStabilityScore = Infinity;
let confidentFrames = 0;
let lostFrames = 0;
let lastStableAt = 0;
let autoCaptureArmed = false;
let autoCaptureCooldown = 0;
let processingEnabled = true;
let steadyCandidate = null;
let steadyFrames = 0;

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function ensureCanvas(width, height) {
  if (!detectCanvas) return;
  if (detectCanvas.width !== width || detectCanvas.height !== height) {
    detectCanvas.width = width;
    detectCanvas.height = height;
  }
}

function ensureMlCanvas(width, height) {
  if (!mlCanvas) return;
  if (mlCanvas.width !== width || mlCanvas.height !== height) {
    mlCanvas.width = width;
    mlCanvas.height = height;
  }
}

function loadOpenCV() {
  if (cvReady) return Promise.resolve();
  if (self.Module && self.Module.onRuntimeInitialized) {
    return new Promise((resolve) => {
      const previous = self.Module.onRuntimeInitialized;
      self.Module.onRuntimeInitialized = () => {
        previous();
        cvReady = true;
        resolve();
      };
    });
  }
  return new Promise((resolve, reject) => {
    self.Module = {
      locateFile: (path) => (path.endsWith(".wasm") ? `${OPENCV_CDN}${path}` : path),
      onRuntimeInitialized: () => {
        cvReady = true;
        resolve();
      }
    };
    try {
      importScripts(`${OPENCV_CDN}opencv.js`);
      if (cvReady) resolve();
    } catch (err) {
      reject(err);
    }
  });
}

function loadOrt() {
  if (ortReady) return Promise.resolve(self.ort);
  return new Promise((resolve, reject) => {
    try {
      importScripts(`${ORT_CDN}ort.webgpu.min.js`);
      if (self.ort) {
        ortReady = true;
        resolve(self.ort);
      } else {
        reject(new Error("ONNX Runtime not available"));
      }
    } catch (err) {
      reject(err);
    }
  });
}

function resolveShape(meta, fallback) {
  const base = Array.isArray(fallback) ? [...fallback] : [];
  if (!meta) return base;
  const dims = meta.dimensions || meta.shape;
  if (!Array.isArray(dims)) return base;
  return dims.map((dim, idx) => {
    if (typeof dim === "number" && Number.isFinite(dim) && dim > 0) return dim;
    return base[idx] ?? 1;
  });
}

function quadArea(quad) {
  if (!quad) return 0;
  let area = 0;
  for (let i = 0; i < quad.length; i += 1) {
    const current = quad[i];
    const next = quad[(i + 1) % quad.length];
    area += current.x * next.y - current.y * next.x;
  }
  return Math.abs(area / 2);
}

function quadAreaRatio(quad) {
  const frameArea = Math.max(videoSize.width * videoSize.height, 1);
  return quadArea(quad) / frameArea;
}

function quadRectangularDeviation(quad) {
  if (!quad?.length) return Infinity;
  const [tl, tr, br, bl] = quad;
  const top = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const right = Math.hypot(br.x - tr.x, br.y - tr.y);
  const bottom = Math.hypot(br.x - bl.x, br.y - bl.y);
  const left = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const verticalDiff = Math.abs(left - right);
  const horizontalDiff = Math.abs(top - bottom);
  return verticalDiff + horizontalDiff;
}

function orderClockwise(pts) {
  const centroid = pts.reduce(
    (acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }),
    { x: 0, y: 0 }
  );
  centroid.x /= pts.length;
  centroid.y /= pts.length;
  return pts
    .map((pt) => ({
      point: pt,
      angle: Math.atan2(pt.y - centroid.y, pt.x - centroid.x)
    }))
    .sort((a, b) => a.angle - b.angle)
    .map((entry) => entry.point);
}

function mapDetectionToVideo(quad, scaleX, scaleY) {
  return quad.map((pt) => ({ x: pt.x * scaleX, y: pt.y * scaleY }));
}

function cloneQuad(quad) {
  return quad?.map((pt) => ({ x: pt.x, y: pt.y })) ?? null;
}

function quadMovement(a, b) {
  if (!a || !b) return Infinity;
  let movement = 0;
  for (let i = 0; i < a.length; i += 1) {
    movement += Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
  }
  return movement / a.length;
}

function quadIoU(a, b) {
  if (!a || !b || a.length !== 4 || b.length !== 4) return 0;
  const width = Math.max(videoSize.width, 1);
  const height = Math.max(videoSize.height, 1);
  const size = 256;
  const scaleX = size / width;
  const scaleY = size / height;

  const buildMask = (quad) => {
    const mask = cv.Mat.zeros(size, size, cv.CV_8UC1);
    const pts = new cv.Mat(4, 1, cv.CV_32SC2);
    for (let i = 0; i < 4; i += 1) {
      const ptr = pts.intPtr(i, 0);
      ptr[0] = Math.round(clamp(quad[i].x * scaleX, 0, size - 1));
      ptr[1] = Math.round(clamp(quad[i].y * scaleY, 0, size - 1));
    }
    const vector = new cv.MatVector();
    vector.push_back(pts);
    cv.fillPoly(mask, vector, new cv.Scalar(255));
    vector.delete();
    pts.delete();
    return mask;
  };

  const maskA = buildMask(a);
  const maskB = buildMask(b);
  const intersection = new cv.Mat();
  const unionMat = new cv.Mat();
  cv.bitwise_and(maskA, maskB, intersection);
  cv.bitwise_or(maskA, maskB, unionMat);
  const inter = cv.countNonZero(intersection);
  const uni = cv.countNonZero(unionMat);
  maskA.delete();
  maskB.delete();
  intersection.delete();
  unionMat.delete();
  if (!uni) return 0;
  return inter / uni;
}

function resetQuadHistory() {
  quadHistory = [];
  smoothedQuad = null;
  quadStabilityScore = Infinity;
  confidentFrames = 0;
  lostFrames = 0;
  autoCaptureArmed = false;
  lastStableAt = 0;
  steadyCandidate = null;
  steadyFrames = 0;
}

function shouldResetQuadHistory(nextQuad) {
  if (!nextQuad || nextQuad.length !== 4) return false;
  const lastQuad = quadHistory.length ? quadHistory[quadHistory.length - 1] : null;
  const referenceQuad = smoothedQuad || lastQuad;
  if (!referenceQuad) return false;

  const movement = quadMovement(referenceQuad, nextQuad);
  if (Number.isFinite(movement) && movement >= QUAD_RESET_MOVEMENT_PX) {
    return true;
  }

  const previousRatio = quadAreaRatio(referenceQuad);
  const nextRatio = quadAreaRatio(nextQuad);
  if (!Number.isFinite(previousRatio) || !Number.isFinite(nextRatio)) {
    return false;
  }
  const ratioDelta = Math.abs(nextRatio - previousRatio);
  const ratioBase = Math.max(previousRatio, nextRatio, 1e-3);
  const relativeDelta = ratioDelta / ratioBase;
  return relativeDelta >= QUAD_RESET_AREA_RATIO;
}

function updateQuadHistory(quad) {
  quadHistory.push(quad);
  if (quadHistory.length > QUAD_HISTORY_LIMIT) quadHistory.shift();
  if (quadHistory.length < QUAD_STABILITY_WINDOW) {
    return quadHistory[quadHistory.length - 1];
  }
  const recent = quadHistory.slice(-QUAD_STABILITY_WINDOW);
  const averaged = recent[0].map((_, idx) => {
    const sum = recent.reduce(
      (acc, q) => ({
        x: acc.x + q[idx].x,
        y: acc.y + q[idx].y
      }),
      { x: 0, y: 0 }
    );
    return {
      x: sum.x / recent.length,
      y: sum.y / recent.length
    };
  });
  let stability = 0;
  for (let i = 1; i < recent.length; i += 1) {
    stability += quadMovement(recent[i - 1], recent[i]);
  }
  quadStabilityScore = stability / Math.max(recent.length - 1, 1);
  return averaged;
}

function detectEdges(srcMat, width, height) {
  const gray = new cv.Mat();
  const enhanced = new cv.Mat();
  const blurred = new cv.Mat();
  const edges = new cv.Mat();
  const paperMask = new cv.Mat();
  const finalMask = new cv.Mat();
  const hierarchy = new cv.Mat();
  const contours = new cv.MatVector();

  try {
    cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY, 0);
    let claheInstance = null;
    if (typeof cv.createCLAHE === "function") {
      claheInstance = cv.createCLAHE(2.0, new cv.Size(8, 8));
      claheInstance.apply(gray, enhanced);
    } else {
      cv.equalizeHist(gray, enhanced);
    }

    cv.GaussianBlur(enhanced, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_REPLICATE);

    cv.Canny(blurred, edges, 38, 110, 3, true);
    const edgeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.dilate(edges, edges, edgeKernel);
    edgeKernel.delete();

    const blockSize = ensureOdd(clamp(Math.round(Math.min(width, height) / 16), 25, 41));
    const cValue = clamp(9, 5, 12);
    cv.adaptiveThreshold(
      blurred,
      paperMask,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      blockSize,
      cValue
    );
    const openKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.morphologyEx(paperMask, paperMask, cv.MORPH_OPEN, openKernel);
    openKernel.delete();
    const closeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(paperMask, paperMask, cv.MORPH_CLOSE, closeKernel);
    closeKernel.delete();

    cv.bitwise_or(edges, paperMask, finalMask);

    cv.findContours(finalMask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    let bestScore = 0;
    let bestQuad = null;

    for (let i = 0; i < contours.size(); i += 1) {
      const contour = contours.get(i);
      const area = cv.contourArea(contour);
      const areaRatio = area / (width * height);
      if (areaRatio < QUAD_MIN_AREA_RATIO || areaRatio > QUAD_MAX_AREA_RATIO) {
        contour.delete();
        continue;
      }

      const perimeter = cv.arcLength(contour, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(contour, approx, perimeter * QUAD_APPROX_EPSILON, true);
      if (approx.rows !== 4) {
        approx.delete();
        contour.delete();
        continue;
      }

      const hull = new cv.Mat();
      cv.convexHull(approx, hull, true, true);
      const isConvex = hull.rows === approx.rows;
      hull.delete();
      if (!isConvex) {
        approx.delete();
        contour.delete();
        continue;
      }

      const points = [];
      for (let j = 0; j < 4; j += 1) {
        const ptr = approx.intPtr(j, 0);
        points.push({ x: ptr[0], y: ptr[1] });
      }
      const ordered = orderClockwise(points);

      const rect = cv.boundingRect(approx);
      const rectArea = rect.width * rect.height;
      const rectangularity = rectArea > 0 ? area / rectArea : 0;
      if (rectangularity < QUAD_MIN_RECTANGULARITY) {
        approx.delete();
        contour.delete();
        continue;
      }

      const aspect = rect.height && rect.width ? rect.width / rect.height : 1;
      if (aspect < QUAD_ASPECT_MIN || aspect > QUAD_ASPECT_MAX) {
        approx.delete();
        contour.delete();
        continue;
      }

      const score = area * rectangularity;
      if (score > bestScore) {
        bestScore = score;
        bestQuad = ordered;
      }

      approx.delete();
      contour.delete();
    }

    if (claheInstance) claheInstance.delete();
    return bestQuad;
  } finally {
    gray.delete();
    enhanced.delete();
    blurred.delete();
    edges.delete();
    paperMask.delete();
    finalMask.delete();
    hierarchy.delete();
    contours.delete();
  }
}

async function ensureModel(modelUrl, input, output) {
  if (!useML || !modelUrl) return null;
  try {
    const ort = await loadOrt();
    if (!modelSession) {
      try {
        modelSession = await ort.InferenceSession.create(modelUrl, {
          executionProviders: ["webgpu", "wasm"],
          graphOptimizationLevel: "all"
        });
      } catch (err) {
        modelSession = await ort.InferenceSession.create(modelUrl, {
          executionProviders: ["wasm"],
          graphOptimizationLevel: "all"
        });
      }
    }
    const inputName = input?.name || modelSession.inputNames?.[0];
    const outputName = output?.name || modelSession.outputNames?.[0];
    const inputMeta = modelSession.inputMetadata?.[inputName];
    const outputMeta = modelSession.outputMetadata?.[outputName];
    const fallbackInput = input?.shape || [1, 3, 256, 256];
    const resolvedInput = resolveShape(inputMeta, fallbackInput);
    const fallbackOutput = output?.shape || [1, 1, resolvedInput[2] || 256, resolvedInput[3] || 256];
    const resolvedOutput = resolveShape(outputMeta, fallbackOutput);
    modelConfig = {
      inputName,
      inputShape: resolvedInput,
      outputName,
      outputShape: resolvedOutput,
      threshold: output?.threshold ?? 0.4
    };
    return modelSession;
  } catch (err) {
    useML = false;
    self.postMessage({ type: "ml-error", error: err.message });
    return null;
  }
}

async function runSegmentation(bitmap) {
  if (!modelSession || !modelConfig || !mlCtx) return null;
  const ort = self.ort;
  const inputName = modelConfig.inputName || modelSession.inputNames[0];
  const outputName = modelConfig.outputName || modelSession.outputNames[0];
  const shape = modelConfig.inputShape || [1, 3, 224, 224];
  const height = shape[2] || 224;
  const width = shape[3] || 224;
  const channels = shape[1] || 3;

  ensureMlCanvas(width, height);
  if (!mlCanvas || !mlCtx) return null;
  mlCtx.drawImage(bitmap, 0, 0, width, height);
  const imageData = mlCtx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const inputTensor = new Float32Array(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const offset = idx * 4;
      inputTensor[idx] = data[offset] / 255;
      inputTensor[idx + width * height] = data[offset + 1] / 255;
      inputTensor[idx + width * height * 2] = data[offset + 2] / 255;
    }
  }
  const feeds = {};
  feeds[inputName] = new ort.Tensor("float32", inputTensor, [1, 3, height, width]);
  const results = await modelSession.run(feeds);
  const output = results[outputName];
  if (!output) return null;
  const flat = output.data;
  const maskFloat = cv.matFromArray(height, width, cv.CV_32FC1, flat);
  const normalized = new cv.Mat();
  cv.normalize(maskFloat, normalized, 0, 255, cv.NORM_MINMAX);
  const mask8 = new cv.Mat();
  normalized.convertTo(mask8, cv.CV_8U);
  cv.threshold(mask8, mask8, modelConfig.threshold * 255, 255, cv.THRESH_BINARY);
  const resized = new cv.Mat();
  cv.resize(mask8, resized, new cv.Size(detectCanvas.width, detectCanvas.height), 0, 0, cv.INTER_LINEAR);
  maskFloat.delete();
  normalized.delete();
  mask8.delete();
  return resized;
}

function applySegmentationMask(src, mask) {
  if (!mask) return null;
  const maskRGBA = new cv.Mat();
  cv.cvtColor(mask, maskRGBA, cv.COLOR_GRAY2RGBA);
  const masked = new cv.Mat();
  cv.bitwise_and(src, maskRGBA, masked);
  maskRGBA.delete();
  return masked;
}

async function detectDocument(bitmap, metadata) {
  if (!cvReady) await loadOpenCV();
  if (!detectCtx) {
    throw new Error("Detection canvas not initialized");
  }
  const ratio = videoSize.height / videoSize.width;
  const targetHeight = Math.round(PROCESS_WIDTH * ratio);
  ensureCanvas(PROCESS_WIDTH, targetHeight);
  detectCtx.drawImage(bitmap, 0, 0, PROCESS_WIDTH, targetHeight);
  const srcMat = cv.imread(detectCanvas);
  let mask = null;
  let masked = null;
  try {
    if (useML && modelSession) {
      mask = await runSegmentation(bitmap);
      if (mask) {
        masked = applySegmentationMask(srcMat, mask);
      }
    }
    const input = masked ?? srcMat;
    const quad = detectEdges(input, input.cols, input.rows);
    if (!quad) {
      lostFrames += 1;
      confidentFrames = 0;
      steadyCandidate = null;
      steadyFrames = 0;
      if (lostFrames >= LOSS_THRESHOLD) {
        resetQuadHistory();
      }
      return null;
    }
    const scaleX = videoSize.width / input.cols;
    const scaleY = videoSize.height / input.rows;
    const mapped = mapDetectionToVideo(quad, scaleX, scaleY);
    if (shouldResetQuadHistory(mapped)) {
      resetQuadHistory();
    }
    const stabilized = updateQuadHistory(mapped);
    smoothedQuad = cloneQuad(stabilized);
    if (!steadyCandidate) {
      steadyCandidate = cloneQuad(smoothedQuad);
      steadyFrames = 1;
    } else {
      const iou = quadIoU(steadyCandidate, smoothedQuad);
      if (Number.isFinite(iou) && iou >= QUAD_READY_IOU) {
        steadyFrames = Math.min(steadyFrames + 1, QUAD_READY_FRAMES + 2);
      } else {
        steadyFrames = 1;
      }
      steadyCandidate = cloneQuad(smoothedQuad);
    }
    confidentFrames = steadyFrames;
    lostFrames = 0;
    return smoothedQuad;
  } finally {
    srcMat.delete();
    if (mask) mask.delete();
    if (masked) masked.delete();
  }
}

function updateFps() {
  const current = now();
  const delta = current - lastFrameTime;
  lastFrameTime = current;
  const fps = 1000 / Math.max(delta, 1);
  fpsWindow.push(fps);
  if (fpsWindow.length > 30) fpsWindow.shift();
  const average = fpsWindow.reduce((acc, value) => acc + value, 0) / fpsWindow.length;
  return average;
}

function evaluateAutoCapture(confident) {
  const timestamp = now();
  if (confident) {
    if (!autoCaptureArmed) {
      autoCaptureArmed = true;
      lastStableAt = timestamp;
    }
    if (timestamp - lastStableAt >= AUTO_CAPTURE_HOLD_MS && timestamp > autoCaptureCooldown) {
      autoCaptureCooldown = timestamp + AUTO_CAPTURE_TIMEOUT_MS;
      return true;
    }
  } else {
    autoCaptureArmed = false;
    lastStableAt = 0;
  }
  return false;
}

async function handleFrameMessage(data) {
  const { bitmap, metadata } = data;
  if (workerBusy) {
    bitmap.close?.();
    return;
  }
  if (!processingEnabled) {
    bitmap.close?.();
    self.postMessage({ type: "idle" });
    return;
  }
  workerBusy = true;
  try {
    const quad = await detectDocument(bitmap, metadata);
    const fps = updateFps();
    const readyFramesMet = quad && steadyFrames >= QUAD_READY_FRAMES;
    const stabilityMet = Number.isFinite(quadStabilityScore)
      ? quadStabilityScore <= QUAD_STABILITY_THRESHOLD
      : true;
    const confident = Boolean(quad && readyFramesMet && stabilityMet);
    const autoCapture = evaluateAutoCapture(confident);
    self.postMessage({
      type: "result",
      quad,
      fps,
      confident,
      stability: quadStabilityScore,
      lostFrames,
      autoCapture
    });
  } catch (err) {
    self.postMessage({ type: "error", message: err.message });
  } finally {
    bitmap.close?.();
    workerBusy = false;
  }
}

self.onmessage = async (event) => {
  const { data } = event;
  if (!data) return;
  const { type } = data;
  switch (type) {
    case "init": {
      videoSize = data.videoSize || videoSize;
      useML = Boolean(data.enableML);
      processingEnabled = true;
      detectCanvas = data.canvas;
      detectCtx = detectCanvas?.getContext("2d");
      if (!detectCtx) {
        self.postMessage({
          type: "init-error",
          message: "OffscreenCanvas 2D context not available"
        });
        break;
      }
      if (typeof OffscreenCanvas === "function") {
        try {
          mlCanvas = new OffscreenCanvas(1, 1);
          mlCtx = mlCanvas.getContext("2d");
        } catch (err) {
          mlCanvas = null;
          mlCtx = null;
        }
      } else {
        mlCanvas = null;
        mlCtx = null;
      }
      if (useML && !mlCtx) {
        useML = false;
      }
      await loadOpenCV();
      if (useML && data.model) {
        await ensureModel(data.model.url, data.model.input, data.model.output);
      }
      self.postMessage({ type: "ready", ml: Boolean(modelSession) });
      break;
    }
    case "frame": {
      if (!cvReady) await loadOpenCV();
      await handleFrameMessage(data);
      break;
    }
    case "toggle-processing": {
      processingEnabled = Boolean(data.enabled);
      break;
    }
    case "reset": {
      resetQuadHistory();
      break;
    }
    case "update-model": {
      if (data.modelUrl) {
        modelSession = null;
        await ensureModel(data.modelUrl, data.input, data.output);
      }
      break;
    }
    case "update-video-size": {
      videoSize = data.videoSize || videoSize;
      break;
    }
    default:
      break;
  }
};
