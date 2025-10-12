const OPENCV_CDN = "https://docs.opencv.org/4.x/";
const PROCESS_WIDTH = 640;
const FRAME_SAMPLE_INTERVAL = 3;
const LOSS_THRESHOLD = 6;
const LOW_FPS_THRESHOLD = 18;
const HAPTIC_LIGHT = 12;
const HAPTIC_SHUTTER = 35;
const QUAD_HISTORY_LIMIT = 6;
const QUAD_RESET_MOVEMENT_PX = 120;
const QUAD_RESET_AREA_RATIO = 0.45;
const QUAD_STABILITY_WINDOW = 4;
const QUAD_STABILITY_THRESHOLD = 22;
const CANNY_LOW_THRESHOLD = 38;
const CANNY_HIGH_THRESHOLD = 110;
const QUAD_MIN_AREA_RATIO = 0.12;
const QUAD_MAX_AREA_RATIO = 0.95;
const QUAD_MIN_RECTANGULARITY = 0.75;
const QUAD_ASPECT_MIN = 0.6;
const QUAD_ASPECT_MAX = 1.8;
const QUAD_APPROX_EPSILON = 0.02;
const QUAD_READY_FRAMES = 5;
const QUAD_READY_IOU = 0.85;
const AUTO_CAPTURE_HOLD_MS = 650;
const AUTO_CAPTURE_COOLDOWN_MS = 2500;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function ensureOdd(value) {
  const rounded = Math.max(1, Math.round(value));
  return rounded % 2 === 0 ? rounded + 1 : rounded;
}

const FEATURE_FLAGS = {
  enableNextGenDetector: true,
  enableClassicDetector: true,
  enableAutoCapture: true,
  enableMLPrefilter: true
};

const FLAG_OVERRIDES = (() => {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const overrides = {};
  if (params.has("nextGenDetection")) {
    overrides.enableNextGenDetector = params.get("nextGenDetection") !== "0";
  }
  if (params.has("classicDetection")) {
    overrides.enableClassicDetector = params.get("classicDetection") === "1";
  }
  if (params.has("autoCapture")) {
    overrides.enableAutoCapture = params.get("autoCapture") !== "0";
  }
  if (params.has("mlPrefilter")) {
    overrides.enableMLPrefilter = params.get("mlPrefilter") !== "0";
  }
  return overrides;
})();

const ACTIVE_FLAGS = { ...FEATURE_FLAGS, ...FLAG_OVERRIDES };

const videoEl = document.getElementById("camera");
const overlayCanvas = document.getElementById("cameraOverlay");
const overlayCtx = overlayCanvas.getContext("2d");
const guideHandleContainer = document.getElementById("guideHandles");
const guideHandles = document.querySelectorAll("#guideHandles .handle");
if (guideHandleContainer) {
  guideHandleContainer.dataset.interactive = "false";
  guideHandleContainer.dataset.visible = "false";
}
const statusLabel = document.getElementById("statusLabel");
const captureBtn = document.getElementById("captureBtn");
const torchBtn = document.getElementById("torchBtn");
const galleryBtn = document.getElementById("galleryBtn");
const galleryInput = document.getElementById("galleryInput");
const toastEl = document.getElementById("toast");
const stageEl = document.querySelector(".stage");
const dropZone = document.getElementById("uploadDropZone");
const autoCaptureBtn = document.getElementById("autoCaptureBtn");
if (torchBtn) {
  torchBtn.dataset.active = "false";
  torchBtn.setAttribute("aria-pressed", "false");
  torchBtn.setAttribute("aria-disabled", "true");
  torchBtn.disabled = true;
}

const previewScreen = document.getElementById("previewScreen");
const liveScreen = document.getElementById("liveScreen");
const previewCanvas = document.getElementById("previewCanvas");
const previewCtx = previewCanvas.getContext("2d");
const adjustCanvas = document.getElementById("adjustCanvas");
const adjustCtx = adjustCanvas.getContext("2d");
const adjustHandleContainer = document.getElementById("adjustHandles");
const adjustHandles = document.querySelectorAll("#adjustHandles .handle");
const filterSelect = document.getElementById("filterSelect");
const scannerApp = document.querySelector(".scanner-app");
if (scannerApp) {
  scannerApp.dataset.status = "search";
}
const controlHint = document.getElementById("controlHint");
const FILTER_MODES = {
  SCAN: "blackWhite",
  GRAYSCALE: "grayscale",
  COLOR: "color"
};
const FILTER_LABELS = {
  [FILTER_MODES.SCAN]: "Scan",
  [FILTER_MODES.GRAYSCALE]: "Grayscale",
  [FILTER_MODES.COLOR]: "Color"
};
if (adjustHandleContainer) {
  adjustHandleContainer.setAttribute("aria-hidden", "true");
  adjustHandleContainer.dataset.interactive = "false";
}
adjustCanvas.dataset.active = "false";

const retakeBtn = document.getElementById("retakeBtn");
const adjustBtn = document.getElementById("adjustBtn");
const saveBtn = document.getElementById("saveBtn");

let cvReady = false;
let animationHandle = null;
let cameraStream = null;
let videoTrack = null;
let imageCapture = null;
let torchEnabled = false;
let lastFrameTime = performance.now();
let frameCounter = 0;
let fps = 0;
let fpsWindow = [];
let confidentFrames = 0;
let lostFrames = 0;
let lastConfident = false;
let smoothedQuad = null;
let defaultQuad = null;
let defaultQuadSize = { width: 0, height: 0 };
let currentQuad = null;
let captureData = null;
let adjustActive = false;
let pointerState = null;
let liveMode = true;
let dropDepth = 0;
let cvLoadPromise = null;
let toastTimeoutId = null;
let currentFilterMode = FILTER_MODES.SCAN;
let quadHistory = [];
let quadStabilityScore = Infinity;
let steadyCandidate = null;
let steadyFrames = 0;
let detectionWorker = null;
let detectionFrameRequestId = null;
let detectionWorkerReady = false;
let detectionWorkerBusy = false;
let detectionSupportsAutoCapture = false;
let nextGenDetectionActive = false;
let autoCaptureEnabled = ACTIVE_FLAGS.enableAutoCapture;
let autoCapturePending = false;
let autoCaptureLastTrigger = 0;
let manualCaptureInFlight = false;
let lastWorkerFps = 0;
let autoCaptureTimerId = null;
let videoResizeObserver = null;

const processCanvas = document.createElement("canvas");
const processCtx = processCanvas.getContext("2d", { willReadFrequently: true });

function vibrate(ms) {
  if (navigator.vibrate) {
    navigator.vibrate(ms);
  }
}

function showToast(message, duration = 2000) {
  if (!toastEl) return;
  if (toastTimeoutId) {
    window.clearTimeout(toastTimeoutId);
    toastTimeoutId = null;
  }
  toastEl.textContent = message;
  toastEl.classList.add("visible");
  toastEl.setAttribute("aria-hidden", "false");
  toastTimeoutId = window.setTimeout(() => {
    toastEl?.classList.remove("visible");
    toastEl?.setAttribute("aria-hidden", "true");
    toastTimeoutId = null;
  }, duration);
}

toastEl?.addEventListener("click", () => {
  toastEl.classList.remove("visible");
  toastEl.setAttribute("aria-hidden", "true");
  if (toastTimeoutId) {
    window.clearTimeout(toastTimeoutId);
    toastTimeoutId = null;
  }
});

function updateAutoCaptureUI() {
  if (!autoCaptureBtn) return;
  autoCaptureBtn.dataset.active = autoCaptureEnabled ? "true" : "false";
  autoCaptureBtn.textContent = autoCaptureEnabled ? "Auto" : "Manual";
  autoCaptureBtn.setAttribute("aria-pressed", autoCaptureEnabled ? "true" : "false");
}

updateAutoCaptureUI();
updateFilterButtons();

function getFilterLabel(mode) {
  return FILTER_LABELS[mode] ?? FILTER_LABELS[FILTER_MODES.SCAN];
}

function updateFilterControl() {
  if (!filterSelect) return;
  filterSelect.value = currentFilterMode;
  const label = getFilterLabel(currentFilterMode);
  filterSelect.setAttribute("aria-label", `Filter ${label}`);
  filterSelect.title = `Filter: ${label}`;
}

function updateFlowUI(screen) {
  if (scannerApp) {
    scannerApp.dataset.screen = screen;
    if (screen === "preview") {
      scannerApp.dataset.status = "preview";
      if (statusLabel) {
        statusLabel.textContent = adjustActive
          ? "Adjust corners before upload"
          : "Preview ready";
      }
    } else if (screen === "live" && scannerApp.dataset.status === "preview") {
      scannerApp.dataset.status = "search";
      if (statusLabel) {
        statusLabel.textContent = "Align your document within the frame";
      }
    }
  }
  if (saveBtn) {
    if (screen === "preview") {
      saveBtn.hidden = false;
      saveBtn.disabled = adjustActive;
      saveBtn.setAttribute("aria-disabled", adjustActive ? "true" : "false");
    } else {
      saveBtn.hidden = true;
      saveBtn.disabled = true;
      saveBtn.setAttribute("aria-disabled", "true");
    }
  }
  if (captureBtn) {
    captureBtn.hidden = screen === "preview";
  }
  if (retakeBtn) {
    retakeBtn.hidden = screen !== "preview";
  }
  if (adjustBtn) {
    adjustBtn.hidden = screen !== "preview";
  }
  if (filterSelect) {
    if (screen !== "preview") {
      filterSelect.disabled = true;
    } else {
      filterSelect.disabled = adjustActive;
    }
  }
  if (controlHint) {
    controlHint.textContent =
      screen === "preview"
        ? adjustActive
          ? "Adjust, upload, or retrace."
          : "Upload, edit, filter, retrace."
        : "Capture, files, or flash.";
  }
}

function setDropZoneActive(active) {
  if (!dropZone) return;
  dropZone.dataset.active = active ? "true" : "false";
  dropZone.setAttribute("aria-hidden", active ? "false" : "true");
}

function hasFileTransfer(event) {
  return Array.from(event?.dataTransfer?.types ?? []).includes("Files");
}

async function handleFileSelection(files, source = "upload") {
  if (!files?.length) {
    showToast("No files to import");
    return;
  }
  const list = Array.from(files);
  const image = list.find((file) => file.type?.startsWith("image/"));
  if (!image) {
    showToast("Please choose an image file");
    return;
  }
  try {
    const sourceLabel =
      source === "gallery" ? "gallery" : source === "drop" ? "drag-and-drop" : "file picker";
    showToast(`Loading document from ${sourceLabel}…`, 2200);
    await ensureCvReady();
    const dataUrl = await fileToDataUrl(image);
    await loadImageToPreview(dataUrl, image.name);
    showToast(`Document ready from ${sourceLabel}`);
  } catch (err) {
    console.error(err);
    showToast("Unable to load image");
  }
}

function handleDragEnter(event) {
  if (!hasFileTransfer(event)) return;
  event.preventDefault();
  if (event.currentTarget === dropZone) return;
  dropDepth += 1;
  if (dropDepth === 1) {
    setDropZoneActive(true);
    showToast("Drop to import document");
  }
}

function handleDragLeave(event) {
  if (!hasFileTransfer(event)) return;
  if (
    event.currentTarget === stageEl &&
    dropZone && event.relatedTarget && dropZone.contains(event.relatedTarget)
  ) {
    return;
  }
  if (
    event.currentTarget === dropZone &&
    stageEl && event.relatedTarget && stageEl.contains(event.relatedTarget)
  ) {
    return;
  }
  dropDepth = Math.max(0, dropDepth - 1);
  if (dropDepth === 0) {
    setDropZoneActive(false);
  }
}

function handleDragOver(event) {
  if (!hasFileTransfer(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
}

async function handleDrop(event) {
  if (!hasFileTransfer(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const files = event.dataTransfer?.files;
  dropDepth = 0;
  setDropZoneActive(false);
  if (!files?.length) return;
  await handleFileSelection(files, "drop");
}

function loadOpenCV() {
  if (window.cv && typeof window.cv.getBuildInformation === "function") {
    return Promise.resolve();
  }
  if (cvLoadPromise) return cvLoadPromise;
  cvLoadPromise = new Promise((resolve, reject) => {
    window.Module = {
      locateFile: (path) => (path.endsWith(".wasm") ? `${OPENCV_CDN}${path}` : path),
      onRuntimeInitialized: resolve
    };
    const script = document.createElement("script");
    script.src = `${OPENCV_CDN}opencv.js`;
    script.async = true;
    script.onerror = () => reject(new Error("Failed to load OpenCV.js"));
    document.head.appendChild(script);
  });
  cvLoadPromise.catch(() => {
    cvLoadPromise = null;
  });
  return cvLoadPromise;
}

async function ensureCvReady() {
  if (cvReady) return;
  await loadOpenCV();
  cvReady = true;
}

function ensureCanvasSize(canvas, width, height) {
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
}

function getDefaultQuad(width, height) {
  const marginX = width * 0.18;
  const marginY = height * 0.18;
  return [
    { x: marginX, y: marginY },
    { x: width - marginX, y: marginY },
    { x: width - marginX, y: height - marginY },
    { x: marginX, y: height - marginY }
  ];
}

function cloneQuad(quad) {
  return quad?.map((pt) => ({ x: pt.x, y: pt.y })) ?? null;
}

function averageQuad(quads) {
  if (!quads?.length) return null;
  const points = quads[0]?.length ?? 0;
  if (!points) return null;
  const sums = Array.from({ length: points }, () => ({ x: 0, y: 0 }));
  quads.forEach((quad) => {
    quad.forEach((pt, idx) => {
      sums[idx].x += pt.x;
      sums[idx].y += pt.y;
    });
  });
  return sums.map(({ x, y }) => ({ x: x / quads.length, y: y / quads.length }));
}

function quadAverageDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let total = 0;
  for (let i = 0; i < a.length; i += 1) {
    total += Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
  }
  return total / a.length;
}

function quadIoU(a, b) {
  if (!a || !b || a.length !== 4 || b.length !== 4) return 0;
  if (!videoEl?.videoWidth || !videoEl?.videoHeight) return 0;
  const width = videoEl.videoWidth;
  const height = videoEl.videoHeight;
  const size = 256;
  const scaleX = size / Math.max(width, 1);
  const scaleY = size / Math.max(height, 1);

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
  quadStabilityScore = Infinity;
  steadyCandidate = null;
  steadyFrames = 0;
  confidentFrames = 0;
  lostFrames = 0;
}

function shouldResetQuadHistory(nextQuad) {
  if (!nextQuad || nextQuad.length !== 4) return false;
  if (!videoEl?.videoWidth || !videoEl?.videoHeight) return false;
  const lastQuad = quadHistory.length ? quadHistory[quadHistory.length - 1] : null;
  const referenceQuad = smoothedQuad || lastQuad;
  if (!referenceQuad) return false;

  const movement = quadAverageDistance(referenceQuad, nextQuad);
  if (Number.isFinite(movement) && movement >= QUAD_RESET_MOVEMENT_PX) {
    return true;
  }

  const frameArea = Math.max(videoEl.videoWidth * videoEl.videoHeight, 1);
  const previousRatio = quadArea(referenceQuad) / frameArea;
  const nextRatio = quadArea(nextQuad) / frameArea;
  if (!Number.isFinite(previousRatio) || !Number.isFinite(nextRatio)) {
    return false;
  }
  const ratioDelta = Math.abs(nextRatio - previousRatio);
  const ratioBase = Math.max(previousRatio, nextRatio, 1e-3);
  return ratioDelta / ratioBase >= QUAD_RESET_AREA_RATIO;
}

function updateQuadHistory(newQuad) {
  if (!newQuad) return null;
  const quadCopy = cloneQuad(newQuad);
  if (!quadCopy) return null;
  if (!quadHistory.length) {
    quadHistory.push(quadCopy);
    quadStabilityScore = Infinity;
    return averageQuad(quadHistory);
  }

  const last = quadHistory[quadHistory.length - 1];
  const movement = quadAverageDistance(last, quadCopy);
  const lastArea = quadArea(last);
  const nextArea = quadArea(quadCopy);
  const areaDelta = Math.abs(nextArea - lastArea) / Math.max(lastArea, nextArea, 1);

  if (movement > QUAD_RESET_MOVEMENT_PX || areaDelta > QUAD_RESET_AREA_RATIO) {
    quadHistory = [quadCopy];
    quadStabilityScore = Infinity;
    return averageQuad(quadHistory);
  }

  quadHistory.push(quadCopy);
  if (quadHistory.length > QUAD_HISTORY_LIMIT) {
    quadHistory.shift();
  }

  if (quadHistory.length < 2) {
    quadStabilityScore = Infinity;
  } else {
    const deltas = [];
    for (let i = 1; i < quadHistory.length; i += 1) {
      deltas.push(quadAverageDistance(quadHistory[i - 1], quadHistory[i]));
    }
    const window = deltas.slice(-QUAD_STABILITY_WINDOW);
    quadStabilityScore =
      window.reduce((acc, value) => acc + value, 0) / window.length;
  }

  return averageQuad(quadHistory);
}

function quadArea(quad) {
  if (!quad) return 0;
  let area = 0;
  for (let i = 0; i < quad.length; i += 1) {
    const p1 = quad[i];
    const p2 = quad[(i + 1) % quad.length];
    area += p1.x * p2.y - p2.x * p1.y;
  }
  return Math.abs(area / 2);
}

function angleBetween(p0, p1, p2) {
  const v1 = { x: p0.x - p1.x, y: p0.y - p1.y };
  const v2 = { x: p2.x - p1.x, y: p2.y - p1.y };
  const dot = v1.x * v2.x + v1.y * v2.y;
  const mag1 = Math.hypot(v1.x, v1.y);
  const mag2 = Math.hypot(v2.x, v2.y);
  if (mag1 === 0 || mag2 === 0) return 0;
  const cos = dot / (mag1 * mag2);
  return Math.acos(Math.min(Math.max(cos, -1), 1));
}

function quadRectangularDeviation(quad) {
  if (!quad || quad.length !== 4) return Infinity;
  const angles = [
    angleBetween(quad[3], quad[0], quad[1]),
    angleBetween(quad[0], quad[1], quad[2]),
    angleBetween(quad[1], quad[2], quad[3]),
    angleBetween(quad[2], quad[3], quad[0])
  ];
  const deg = angles.map((a) => (a * 180) / Math.PI);
  return deg.reduce((acc, val) => acc + Math.abs(90 - val), 0) / deg.length;
}

function isQuadRectangular(quad) {
  return quadRectangularDeviation(quad) < QUAD_MAX_RECT_DEVIATION;
}

function orderClockwise(points) {
  const sum = points.reduce(
    (acc, pt) => ({ x: acc.x + pt.x, y: acc.y + pt.y }),
    { x: 0, y: 0 }
  );
  const center = { x: sum.x / points.length, y: sum.y / points.length };
  return points
    .map((pt) => ({ pt, angle: Math.atan2(pt.y - center.y, pt.x - center.x) }))
    .sort((a, b) => a.angle - b.angle)
    .map((entry) => entry.pt);
}

function drawGuide(quad, confident, displayRect) {
  if (!overlayCtx || !videoEl) return;
  if (!quad || quad.length !== 4 || !displayRect?.width || !displayRect?.height) {
    if (guideHandleContainer) {
      guideHandleContainer.dataset.visible = "false";
    }
    return;
  }

  const videoWidth = videoEl.videoWidth;
  const videoHeight = videoEl.videoHeight;
  if (!videoWidth || !videoHeight) return;

  const scale = Math.max(displayRect.width / videoWidth, displayRect.height / videoHeight);
  const offsetX = (displayRect.width - videoWidth * scale) / 2;
  const offsetY = (displayRect.height - videoHeight * scale) / 2;

  const now = performance.now();
  const pulse = confident ? (Math.sin(now / 640) + 1) / 2 : 0;
  const strokeColor = confident
    ? `rgba(130, 255, 222, ${0.75 + pulse * 0.2})`
    : "rgba(255, 255, 255, 0.7)";
  const cornerColor = confident
    ? `rgba(130, 255, 222, ${0.78 + pulse * 0.15})`
    : "rgba(255, 255, 255, 0.75)";
  const shadowColor = confident ? `rgba(130, 255, 222, ${0.4 + pulse * 0.2})` : "rgba(0, 0, 0, 0.35)";

  overlayCtx.save();
  overlayCtx.lineJoin = "round";
  overlayCtx.lineCap = "round";
  overlayCtx.lineWidth = confident ? 2 + pulse * 0.6 : 1.6;
  overlayCtx.strokeStyle = strokeColor;
  overlayCtx.shadowColor = shadowColor;
  overlayCtx.shadowBlur = confident ? 16 * (0.5 + pulse * 0.5) : 6;
  overlayCtx.setLineDash([]);

  overlayCtx.beginPath();
  const screenPoints = quad.map((pt) => ({
    x: pt.x * scale + offsetX,
    y: pt.y * scale + offsetY
  }));
  screenPoints.forEach((pt, idx) => {
    if (idx === 0) overlayCtx.moveTo(pt.x, pt.y);
    else overlayCtx.lineTo(pt.x, pt.y);
  });
  overlayCtx.closePath();
  overlayCtx.stroke();

  overlayCtx.shadowBlur = 0;
  overlayCtx.setLineDash([]);
  overlayCtx.fillStyle = cornerColor;
  const cornerRadius = confident ? 6 + pulse * 2.2 : 5 + pulse * 1.8;
  screenPoints.forEach((pt) => {
    overlayCtx.beginPath();
    overlayCtx.arc(pt.x, pt.y, cornerRadius, 0, Math.PI * 2);
    overlayCtx.fill();
  });

  overlayCtx.restore();

  guideHandles.forEach((handle, idx) => {
    const pt = screenPoints[idx];
    const left = (pt.x / displayRect.width) * 100;
    const top = (pt.y / displayRect.height) * 100;
    handle.style.left = `${left}%`;
    handle.style.top = `${top}%`;
    handle.dataset.state = confident ? "steady" : "tracking";
  });
  if (guideHandleContainer) {
    guideHandleContainer.dataset.visible = "true";
    guideHandleContainer.dataset.state = confident ? "steady" : "tracking";
    guideHandleContainer.dataset.interactive = "false";
  }
}

function updateStatus(confident, lowFps = false, calibrating = false) {
  if (confident) {
    statusLabel.textContent = "Hold steady to capture";
    if (scannerApp) {
      scannerApp.dataset.status = "ready";
    }
  } else if (calibrating) {
    statusLabel.textContent = "Hold steady, calibrating";
    if (scannerApp) {
      scannerApp.dataset.status = "calibrating";
    }
  } else if (lowFps) {
    statusLabel.textContent = "Optimizing clarity…";
    if (scannerApp) {
      scannerApp.dataset.status = "calibrating";
    }
  } else {
    statusLabel.textContent = "Align your document within the frame";
    if (scannerApp) {
      scannerApp.dataset.status = "search";
    }
  }
}

function toggleAutoCapture() {
  autoCaptureEnabled = !autoCaptureEnabled;
  updateAutoCaptureUI();
  if (!autoCaptureEnabled) {
    clearAutoCaptureTimer();
  }
  showToast(autoCaptureEnabled ? "Auto capture on" : "Auto capture off");
}

function supportsNextGenDetection() {
  return (
    typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof createImageBitmap === "function" &&
    videoEl &&
    typeof videoEl.requestVideoFrameCallback === "function"
  );
}

function getDetectionModelConfig() {
  if (!ACTIVE_FLAGS.enableMLPrefilter) return null;
  return {
    url: "./models/document-segmentation.onnx",
    input: { name: "input", shape: [1, 3, 256, 256] },
    output: { name: "mask", threshold: 0.4 }
  };
}

function stopDetectionWorker() {
  if (detectionFrameRequestId && typeof videoEl?.cancelVideoFrameCallback === "function") {
    videoEl.cancelVideoFrameCallback(detectionFrameRequestId);
  }
  detectionFrameRequestId = null;
  detectionWorkerReady = false;
  detectionWorkerBusy = false;
  nextGenDetectionActive = false;
  detectionSupportsAutoCapture = false;
  if (detectionWorker) {
    detectionWorker.terminate();
  }
  detectionWorker = null;
}

function scheduleNextVideoFrame() {
  if (!nextGenDetectionActive || !videoEl) return;
  detectionFrameRequestId = videoEl.requestVideoFrameCallback(handleVideoFrameForWorker);
}

async function handleVideoFrameForWorker(_now, metadata) {
  if (!detectionWorker || !detectionWorkerReady || detectionWorkerBusy || !liveMode) {
    scheduleNextVideoFrame();
    return;
  }
  detectionWorkerBusy = true;
  try {
    const bitmap = await createImageBitmap(videoEl);
    detectionWorker.postMessage(
      {
        type: "frame",
        bitmap,
        metadata
      },
      [bitmap]
    );
  } catch (err) {
    detectionWorkerBusy = false;
  }
  scheduleNextVideoFrame();
}

function handleDetectionWorkerMessage(event) {
  const { data } = event;
  if (!data) return;
  switch (data.type) {
    case "ready": {
      detectionWorkerReady = true;
      detectionSupportsAutoCapture = Boolean(data.ml);
      nextGenDetectionActive = true;
      scheduleNextVideoFrame();
      break;
    }
    case "result": {
      detectionWorkerBusy = false;
      lastWorkerFps = data.fps ?? lastWorkerFps;
      handleDetectionResult(data);
      break;
    }
    case "idle": {
      detectionWorkerBusy = false;
      break;
    }
    case "error": {
      detectionWorkerBusy = false;
      console.error("Detector worker error", data.message);
      break;
    }
    case "init-error": {
      console.warn("Detector worker unavailable", data.message);
      stopDetectionWorker();
      if (ACTIVE_FLAGS.enableClassicDetector) {
        startClassicDetection();
      }
      break;
    }
    case "ml-error": {
      detectionWorkerBusy = false;
      console.warn("Document ML pre-filter failed", data.error);
      break;
    }
    default:
      break;
  }
}

function triggerAutoCaptureFromWorker() {
  if (!autoCaptureEnabled) return;
  const nowTs = performance.now();
  if (nowTs - autoCaptureLastTrigger < AUTO_CAPTURE_COOLDOWN_MS) return;
  if (!autoCapturePending && liveMode && !manualCaptureInFlight) {
    autoCaptureLastTrigger = nowTs;
    autoCapturePending = true;
    openPreview(true).finally(() => {
      autoCapturePending = false;
    });
  }
}

function handleDetectionResult(payload) {
  const { quad, confident, stability, autoCapture, lostFrames: lost, fps: workerFps } = payload;
  quadStabilityScore = stability ?? Infinity;
  if (Array.isArray(quad) && quad.length === 4) {
    smoothedQuad = cloneQuad(quad);
    currentQuad = cloneQuad(quad);
  } else {
    smoothedQuad = null;
  }
  if (videoEl.videoWidth && videoEl.videoHeight) {
    if (
      !defaultQuad ||
      defaultQuadSize.width !== videoEl.videoWidth ||
      defaultQuadSize.height !== videoEl.videoHeight
    ) {
      defaultQuad = getDefaultQuad(videoEl.videoWidth, videoEl.videoHeight);
      defaultQuadSize = { width: videoEl.videoWidth, height: videoEl.videoHeight };
    }
  }
  const displayRect = overlayCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (displayRect.width && displayRect.height) {
    ensureCanvasSize(overlayCanvas, displayRect.width * dpr, displayRect.height * dpr);
    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.clearRect(0, 0, displayRect.width, displayRect.height);
    const quadToDraw = currentQuad
      ? cloneQuad(currentQuad)
      : getDefaultQuad(videoEl.videoWidth, videoEl.videoHeight);
    currentQuad = quadToDraw;
    drawGuide(quadToDraw, confident, displayRect);
  }
  const lowFps = (workerFps ?? lastWorkerFps ?? 0) < LOW_FPS_THRESHOLD;
  const calibrating = !confident && (Array.isArray(quad) || Number.isFinite(quadStabilityScore));
  updateStatus(confident, lowFps, calibrating);
  if (confident && !lastConfident) {
    vibrate(HAPTIC_LIGHT);
  }
  lastConfident = confident;
  lostFrames = lost ?? 0;
  confidentFrames = confident ? Math.min(confidentFrames + 1, QUAD_READY_FRAMES) : 0;
  if (!confident) {
    clearAutoCaptureTimer();
  }
  if (autoCapture) {
    triggerAutoCaptureFromWorker();
  }
}

function startDetectionWorker() {
  if (!supportsNextGenDetection()) return false;
  stopClassicDetection();
  stopDetectionWorker();
  try {
    detectionWorker = new Worker(new URL("./detectorWorker.js", import.meta.url));
  } catch (err) {
    console.warn("Unable to start detector worker", err);
    detectionWorker = null;
    return false;
  }
  detectionWorker.onmessage = handleDetectionWorkerMessage;
  detectionWorker.onerror = (err) => {
    console.error("Detector worker crashed", err.message);
    stopDetectionWorker();
    if (ACTIVE_FLAGS.enableClassicDetector) {
      startClassicDetection();
    }
  };
  const ratio = videoEl.videoHeight / Math.max(videoEl.videoWidth, 1);
  const targetHeight = Math.round(PROCESS_WIDTH * ratio) || PROCESS_WIDTH;
  const offscreen = new OffscreenCanvas(PROCESS_WIDTH, targetHeight);
  detectionWorker.postMessage(
    {
      type: "init",
      canvas: offscreen,
      videoSize: { width: videoEl.videoWidth, height: videoEl.videoHeight },
      enableML: ACTIVE_FLAGS.enableMLPrefilter,
      model: getDetectionModelConfig()
    },
    [offscreen]
  );
  return true;
}

function startClassicDetection() {
  if (!ACTIVE_FLAGS.enableClassicDetector) return;
  stopDetectionWorker();
  if (animationHandle) cancelAnimationFrame(animationHandle);
  animationHandle = requestAnimationFrame(processFrame);
}

function stopClassicDetection() {
  if (animationHandle) cancelAnimationFrame(animationHandle);
  animationHandle = null;
}

function resetLiveDetection() {
  smoothedQuad = null;
  currentQuad = null;
  quadHistory = [];
  quadStabilityScore = Infinity;
  confidentFrames = 0;
  lostFrames = 0;
  lastConfident = false;
  clearAutoCaptureTimer();
  autoCapturePending = false;
  detectionWorker?.postMessage({ type: "reset" });
  if (guideHandleContainer) {
    guideHandleContainer.dataset.visible = "false";
  }
  guideHandles.forEach((handle) => {
    handle.dataset.state = "tracking";
  });
}

function clearAutoCaptureTimer() {
  if (autoCaptureTimerId) {
    window.clearTimeout(autoCaptureTimerId);
    autoCaptureTimerId = null;
  }
}

function scheduleAutoCapture() {
  if (!autoCaptureEnabled || autoCapturePending || manualCaptureInFlight) return;
  const nowTs = performance.now();
  if (nowTs - autoCaptureLastTrigger < AUTO_CAPTURE_COOLDOWN_MS) return;
  clearAutoCaptureTimer();
  autoCaptureTimerId = window.setTimeout(() => {
    autoCaptureTimerId = null;
    autoCaptureLastTrigger = performance.now();
    autoCapturePending = true;
    openPreview(true).finally(() => {
      autoCapturePending = false;
    });
  }, AUTO_CAPTURE_HOLD_MS);
}

function isIOS() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const platform = navigator.platform || "";
  return /iPad|iPhone|iPod/.test(ua) || (platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function ensureVideoResizeObserver() {
  if (videoResizeObserver || typeof ResizeObserver === "undefined" || !videoEl) return;
  videoResizeObserver = new ResizeObserver(() => {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return;
    detectionWorker?.postMessage({
      type: "update-video-size",
      videoSize: { width: videoEl.videoWidth, height: videoEl.videoHeight }
    });
  });
  videoResizeObserver.observe(videoEl);
}

function mapDetectionToVideo(quad, scaleX, scaleY) {
  return quad.map((pt) => ({ x: pt.x * scaleX, y: pt.y * scaleY }));
}

function detectDocument(srcMat, width, height) {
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
    let clahe = null;
    if (typeof cv.createCLAHE === "function") {
      clahe = cv.createCLAHE(2.0, new cv.Size(8, 8));
      clahe.apply(gray, enhanced);
    } else {
      cv.equalizeHist(gray, enhanced);
    }

    cv.GaussianBlur(enhanced, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_REPLICATE);

    cv.Canny(blurred, edges, CANNY_LOW_THRESHOLD, CANNY_HIGH_THRESHOLD, 3, true);
    const edgeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.dilate(edges, edges, edgeKernel);
    edgeKernel.delete();

    const block = ensureOdd(clamp(Math.round(Math.min(width, height) / 16), 25, 41));
    const cValue = 9;
    cv.adaptiveThreshold(
      blurred,
      paperMask,
      255,
      cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      cv.THRESH_BINARY_INV,
      block,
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

    if (clahe) clahe.delete();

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

function updateFPS(now) {
  const delta = now - lastFrameTime;
  lastFrameTime = now;
  const current = 1000 / Math.max(delta, 1);
  fpsWindow.push(current);
  if (fpsWindow.length > 30) fpsWindow.shift();
  fps = fpsWindow.reduce((acc, val) => acc + val, 0) / fpsWindow.length;
}

function processFrame() {
  animationHandle = requestAnimationFrame(processFrame);
  if (!ACTIVE_FLAGS.enableClassicDetector || nextGenDetectionActive) {
    return;
  }
  if (!liveMode) return;
  if (!videoEl.videoWidth || !videoEl.videoHeight || !cvReady) return;

  const now = performance.now();
  updateFPS(now);

  frameCounter += 1;
  const shouldProcess = frameCounter % FRAME_SAMPLE_INTERVAL === 0;
  const lowFps = fps < LOW_FPS_THRESHOLD;

  const displayRect = overlayCanvas.getBoundingClientRect();
  if (!displayRect.width || !displayRect.height) return;
  const dpr = window.devicePixelRatio || 1;
  ensureCanvasSize(overlayCanvas, displayRect.width * dpr, displayRect.height * dpr);
  overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  overlayCtx.clearRect(0, 0, displayRect.width, displayRect.height);

  const defaultQuadWidth = videoEl.videoWidth;
  const defaultQuadHeight = videoEl.videoHeight;
  if (
    !defaultQuad ||
    defaultQuadSize.width !== defaultQuadWidth ||
    defaultQuadSize.height !== defaultQuadHeight
  ) {
    defaultQuad = getDefaultQuad(defaultQuadWidth, defaultQuadHeight);
    defaultQuadSize = { width: defaultQuadWidth, height: defaultQuadHeight };
  }

  let quad = null;
  if (shouldProcess && !lowFps) {
    const ratio = videoEl.videoHeight / videoEl.videoWidth;
    const targetWidth = PROCESS_WIDTH;
    const targetHeight = Math.round(PROCESS_WIDTH * ratio);
    ensureCanvasSize(processCanvas, targetWidth, targetHeight);
    processCtx.drawImage(videoEl, 0, 0, targetWidth, targetHeight);
    const src = cv.imread(processCanvas);
    quad = detectDocument(src, targetWidth, targetHeight);
    src.delete();

    if (quad) {
      const scaleX = videoEl.videoWidth / targetWidth;
      const scaleY = videoEl.videoHeight / targetHeight;
      quad = mapDetectionToVideo(quad, scaleX, scaleY);
      if (shouldResetQuadHistory(quad)) {
        resetQuadHistory();
      }
      const stabilized = updateQuadHistory(quad);
      smoothedQuad = stabilized ?? cloneQuad(quad);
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
    } else {
      lostFrames += 1;
      steadyCandidate = null;
      steadyFrames = 0;
      confidentFrames = 0;
      if (lostFrames >= LOSS_THRESHOLD) {
        smoothedQuad = null;
        resetQuadHistory();
      }
    }
  }

  const stable = Number.isFinite(quadStabilityScore)
    ? quadStabilityScore <= QUAD_STABILITY_THRESHOLD
    : true;
  const ready = Boolean(smoothedQuad && steadyFrames >= QUAD_READY_FRAMES);
  const confident = Boolean(smoothedQuad && ready && stable);
  const calibrating = Boolean(
    smoothedQuad &&
      !confident &&
      (steadyFrames > 0 || Number.isFinite(quadStabilityScore))
  );
  if (confident && !lastConfident) {
    vibrate(HAPTIC_LIGHT);
  }
  lastConfident = confident;

  currentQuad = smoothedQuad ? cloneQuad(smoothedQuad) : cloneQuad(defaultQuad);
  drawGuide(currentQuad, confident, displayRect);
  updateStatus(confident, lowFps, calibrating);

  if (confident) {
    scheduleAutoCapture();
  } else {
    clearAutoCaptureTimer();
  }
}

async function startCamera() {
  try {
    const advancedControls = [
      { focusMode: "continuous" },
      { exposureMode: "continuous" },
      { whiteBalanceMode: "continuous" }
    ];
    const videoConstraints = {
      facingMode: { ideal: "environment" },
      width: { ideal: 1920, max: 2560 },
      height: { ideal: 1080, max: 1440 },
      frameRate: { ideal: 30, min: 24 },
      aspectRatio: { ideal: 3 / 4 },
      advanced: advancedControls
    };
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: videoConstraints
    });
    videoEl.srcObject = cameraStream;
    videoTrack = cameraStream.getVideoTracks()[0];
    checkTorchSupport();
    ensureVideoResizeObserver();
    try {
      imageCapture = typeof ImageCapture !== "undefined" ? new ImageCapture(videoTrack) : null;
    } catch (err) {
      imageCapture = null;
    }
    ensureCvReady().catch((err) => {
      console.warn("OpenCV load failed", err);
    });
    videoEl.addEventListener(
      "loadedmetadata",
      () => {
        resetLiveDetection();
        if (videoEl.videoWidth && videoEl.videoHeight) {
          detectionWorker?.postMessage({
            type: "update-video-size",
            videoSize: { width: videoEl.videoWidth, height: videoEl.videoHeight }
          });
        }
        const started =
          ACTIVE_FLAGS.enableNextGenDetector && supportsNextGenDetection()
            ? startDetectionWorker()
            : false;
        if (!started && ACTIVE_FLAGS.enableClassicDetector) {
          startClassicDetection();
        }
      },
      { once: true }
    );
    showToast("Camera stream started");
  } catch (err) {
    showToast("Unable to access camera");
    console.error(err);
  }
}

function checkTorchSupport() {
  if (!torchBtn) return;
  if (!videoTrack) return;
  const capabilities = videoTrack.getCapabilities?.();
  const supported = !isIOS() && Boolean(capabilities?.torch);
  torchBtn.disabled = !supported;
  torchBtn.setAttribute("aria-disabled", supported ? "false" : "true");
  if (!supported) {
    torchEnabled = false;
    torchBtn.dataset.active = "false";
    torchBtn.setAttribute("aria-pressed", "false");
  }
}

async function toggleTorch() {
  if (!videoTrack) {
    showToast("Torch not available");
    return;
  }
  if (torchBtn?.disabled) {
    showToast("Torch not available");
    return;
  }
  torchEnabled = !torchEnabled;
  try {
    await videoTrack.applyConstraints({ advanced: [{ torch: torchEnabled }] });
    torchBtn.dataset.active = String(torchEnabled);
    torchBtn.setAttribute("aria-pressed", torchEnabled ? "true" : "false");
    showToast(torchEnabled ? "Torch enabled" : "Torch disabled");
  } catch (err) {
    torchEnabled = false;
    torchBtn.dataset.active = "false";
    torchBtn.setAttribute("aria-pressed", "false");
    showToast("Unable to toggle torch");
  }
}

function stopCamera() {
  if (!cameraStream) return;
  cameraStream.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  videoTrack = null;
  imageCapture = null;
  if (torchBtn) {
    torchEnabled = false;
    torchBtn.dataset.active = "false";
    torchBtn.setAttribute("aria-pressed", "false");
    torchBtn.disabled = true;
    torchBtn.setAttribute("aria-disabled", "true");
  }
  stopDetectionWorker();
  stopClassicDetection();
  if (videoResizeObserver) {
    videoResizeObserver.disconnect();
    videoResizeObserver = null;
  }
}

function switchScreen(screen) {
  if (screen === "preview") {
    liveMode = false;
    detectionWorker?.postMessage({ type: "toggle-processing", enabled: false });
    clearAutoCaptureTimer();
    liveScreen.dataset.active = "false";
    previewScreen.dataset.active = "true";
    overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    if (guideHandleContainer) {
      guideHandleContainer.dataset.visible = "false";
    }
    updateFlowUI("preview");
  } else {
    liveMode = true;
    detectionWorker?.postMessage({ type: "toggle-processing", enabled: true });
    if (nextGenDetectionActive) {
      scheduleNextVideoFrame();
    }
    previewScreen.dataset.active = "false";
    liveScreen.dataset.active = "true";
    if (adjustBtn) {
      adjustBtn.dataset.active = "false";
      adjustBtn.setAttribute("aria-pressed", "false");
      adjustBtn.textContent = "Edit";
    }
    adjustCanvas.dataset.active = "false";
    adjustCanvas.setAttribute("aria-hidden", "true");
    adjustHandleContainer.setAttribute("aria-hidden", "true");
    adjustHandleContainer.dataset.interactive = "false";
    adjustActive = false;
    if (filterSelect) {
      filterSelect.disabled = true;
    }
    pointerState = null;
    updateFlowUI("live");
  }
}

function drawPreview(mat) {
  if (!mat) return;
  ensureCanvasSize(previewCanvas, mat.cols, mat.rows);
  previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
  cv.imshow(previewCanvas, mat);
}

function updateFilterButtons() {
  updateFilterControl();
}

function setFilterMode(mode) {
  if (!mode || currentFilterMode === mode) {
    updateFilterButtons();
    return;
  }
  const values = Object.values(FILTER_MODES);
  if (!values.includes(mode)) return;
  currentFilterMode = mode;
  updateFilterButtons();
  if (previewScreen?.dataset.active === "true") {
    renderPreview();
  }
}

function applyBlackWhiteFilter(src) {
  const gray = new cv.Mat();
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);

  const enhanced = new cv.Mat();
  if (typeof cv.createCLAHE === "function") {
    const clahe = cv.createCLAHE(2.0, new cv.Size(8, 8));
    clahe.apply(gray, enhanced);
    clahe.delete();
  } else {
    cv.equalizeHist(gray, enhanced);
  }

  const blurred = new cv.Mat();
  cv.medianBlur(enhanced, blurred, 3);

  const block = ensureOdd(clamp(Math.round(Math.min(src.cols, src.rows) / 16), 25, 41));
  const cValue = clamp(9, 5, 12);
  const binary = new cv.Mat();
  cv.adaptiveThreshold(
    blurred,
    binary,
    255,
    cv.ADAPTIVE_THRESH_GAUSSIAN_C,
    cv.THRESH_BINARY,
    block,
    cValue
  );

  const cleaned = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  cv.morphologyEx(binary, cleaned, cv.MORPH_OPEN, kernel);
  kernel.delete();

  const result = new cv.Mat();
  cv.cvtColor(cleaned, result, cv.COLOR_GRAY2RGBA, 0);

  gray.delete();
  enhanced.delete();
  blurred.delete();
  binary.delete();
  cleaned.delete();

  return result;
}

function applyGrayscaleFilter(src) {
  const gray = new cv.Mat();
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);

  const enhanced = new cv.Mat();
  if (typeof cv.createCLAHE === "function") {
    const clahe = cv.createCLAHE(2.0, new cv.Size(8, 8));
    clahe.apply(gray, enhanced);
    clahe.delete();
  } else {
    cv.equalizeHist(gray, enhanced);
  }

  const smoothed = new cv.Mat();
  cv.bilateralFilter(enhanced, smoothed, 5, 40, 30, cv.BORDER_DEFAULT);

  const result = new cv.Mat();
  cv.cvtColor(smoothed, result, cv.COLOR_GRAY2RGBA, 0);

  gray.delete();
  enhanced.delete();
  smoothed.delete();

  return result;
}

function applyColorFilter(src) {
  const floatMat = new cv.Mat();
  src.convertTo(floatMat, cv.CV_32FC4);

  const channels = new cv.MatVector();
  cv.split(floatMat, channels);
  const means = [];
  for (let i = 0; i < 3; i += 1) {
    const channel = channels.get(i);
    const mean = cv.mean(channel)[0];
    means.push(mean);
  }
  const meanGray = (means[0] + means[1] + means[2]) / Math.max(means.length, 1);
  for (let i = 0; i < 3; i += 1) {
    const channel = channels.get(i);
    const scale = meanGray / Math.max(means[i], 1);
    channel.convertTo(channel, -1, scale, 0);
    channels.set(i, channel);
  }
  cv.merge(channels, floatMat);
  channels.delete();

  const balanced = new cv.Mat();
  floatMat.convertTo(balanced, cv.CV_8UC4);
  floatMat.delete();

  const denoised = new cv.Mat();
  cv.bilateralFilter(balanced, denoised, 5, 40, 30, cv.BORDER_DEFAULT);

  const stretched = new cv.Mat();
  const stretchChannels = new cv.MatVector();
  cv.split(denoised, stretchChannels);
  for (let i = 0; i < stretchChannels.size(); i += 1) {
    const channel = stretchChannels.get(i);
    const minMax = cv.minMaxLoc(channel);
    const alpha = minMax.maxVal > minMax.minVal ? 255 / (minMax.maxVal - minMax.minVal) : 1;
    const beta = -minMax.minVal * alpha;
    channel.convertTo(channel, -1, alpha, beta);
    stretchChannels.set(i, channel);
  }
  cv.merge(stretchChannels, stretched);
  stretchChannels.delete();

  const sharpened = new cv.Mat();
  const blur = new cv.Mat();
  cv.GaussianBlur(stretched, blur, new cv.Size(0, 0), 1.1);
  cv.addWeighted(stretched, 1.08, blur, -0.08, 0, sharpened);

  balanced.delete();
  denoised.delete();
  stretched.delete();
  blur.delete();

  return sharpened;
}

function applyFilterForMode(src, mode) {
  switch (mode) {
    case FILTER_MODES.COLOR:
      return applyColorFilter(src);
    case FILTER_MODES.GRAYSCALE:
      return applyGrayscaleFilter(src);
    case FILTER_MODES.SCAN:
    default:
      return applyBlackWhiteFilter(src);
  }
}

function computeWarpSize(quad) {
  const widthTop = Math.hypot(quad[0].x - quad[1].x, quad[0].y - quad[1].y);
  const widthBottom = Math.hypot(quad[3].x - quad[2].x, quad[3].y - quad[2].y);
  const heightLeft = Math.hypot(quad[0].x - quad[3].x, quad[0].y - quad[3].y);
  const heightRight = Math.hypot(quad[1].x - quad[2].x, quad[1].y - quad[2].y);
  const width = Math.max(Math.round(Math.max(widthTop, widthBottom)), 32);
  const height = Math.max(Math.round(Math.max(heightLeft, heightRight)), 32);
  return { width: Math.round(width), height: Math.round(height) };
}

function warpPerspective(src, quad) {
  const size = computeWarpSize(quad);
  const dst = new cv.Mat();
  const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    quad[0].x,
    quad[0].y,
    quad[1].x,
    quad[1].y,
    quad[2].x,
    quad[2].y,
    quad[3].x,
    quad[3].y
  ]);
  const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0,
    0,
    size.width,
    0,
    size.width,
    size.height,
    0,
    size.height
  ]);
  const M = cv.getPerspectiveTransform(srcTri, dstTri);
  cv.warpPerspective(src, dst, M, new cv.Size(size.width, size.height), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  srcTri.delete();
  dstTri.delete();
  M.delete();
  return dst;
}

async function captureFrame() {
  if (imageCapture) {
    try {
      const photo = await imageCapture.takePhoto();
      const bitmap = await createImageBitmap(photo);
      const captureCanvas = document.createElement("canvas");
      captureCanvas.width = bitmap.width;
      captureCanvas.height = bitmap.height;
      const ctx = captureCanvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const imageData = ctx.getImageData(0, 0, captureCanvas.width, captureCanvas.height);
      return {
        width: captureCanvas.width,
        height: captureCanvas.height,
        imageData,
        canvas: captureCanvas
      };
    } catch (err) {
      console.warn("ImageCapture failed, falling back to video frame", err);
    }
  }
  if (!videoEl.videoWidth || !videoEl.videoHeight) return null;
  const captureCanvas = document.createElement("canvas");
  captureCanvas.width = videoEl.videoWidth;
  captureCanvas.height = videoEl.videoHeight;
  const ctx = captureCanvas.getContext("2d");
  ctx.drawImage(videoEl, 0, 0, captureCanvas.width, captureCanvas.height);
  const imageData = ctx.getImageData(0, 0, captureCanvas.width, captureCanvas.height);
  return {
    width: captureCanvas.width,
    height: captureCanvas.height,
    imageData,
    canvas: captureCanvas
  };
}

function renderPreview() {
  if (!captureData || !currentQuad) return;
  const quad = cloneQuad(currentQuad);
  const src = cv.matFromImageData(captureData.imageData);
  const warped = warpPerspective(src, quad);
  const filtered = applyFilterForMode(warped, currentFilterMode);
  drawPreview(filtered);
  src.delete();
  warped.delete();
  filtered.delete();
}

async function openPreview(auto = false) {
  if (manualCaptureInFlight) return;
  manualCaptureInFlight = true;
  clearAutoCaptureTimer();
  autoCaptureLastTrigger = performance.now();
  try {
    await ensureCvReady();
    const captured = await captureFrame();
    if (!captured) {
      showToast("Unable to capture frame");
      return;
    }
    captureData = captured;
    const frozenQuad =
      smoothedQuad ? cloneQuad(smoothedQuad) : currentQuad ? cloneQuad(currentQuad) : null;
    const scaleX =
      videoEl.videoWidth && captured.width
        ? captured.width / videoEl.videoWidth
        : 1;
    const scaleY =
      videoEl.videoHeight && captured.height
        ? captured.height / videoEl.videoHeight
        : 1;
    currentQuad = frozenQuad
      ? frozenQuad.map((pt) => ({ x: pt.x * scaleX, y: pt.y * scaleY }))
      : getDefaultQuad(captured.width, captured.height);
    renderPreview();
    switchScreen("preview");
    showToast(auto ? "Auto capture ready" : "Frame captured");
    vibrate(HAPTIC_SHUTTER);
  } catch (err) {
    console.error(err);
    showToast("Unable to capture frame");
  } finally {
    manualCaptureInFlight = false;
  }
}

function startAdjustMode() {
  if (!captureData || !currentQuad) return;
  adjustActive = true;
  adjustCanvas.dataset.active = "true";
  adjustCanvas.setAttribute("aria-hidden", "false");
  adjustHandleContainer.setAttribute("aria-hidden", "false");
  adjustHandleContainer.dataset.interactive = "true";
  if (adjustBtn) {
    adjustBtn.dataset.active = "true";
    adjustBtn.setAttribute("aria-pressed", "true");
    adjustBtn.textContent = "Done";
  }
  if (filterSelect) {
    filterSelect.disabled = true;
  }
  drawAdjustView();
  showToast("Adjust corners enabled");
  updateFlowUI("preview");
}

function stopAdjustMode() {
  adjustActive = false;
  adjustCanvas.dataset.active = "false";
  adjustCanvas.setAttribute("aria-hidden", "true");
  adjustHandleContainer.setAttribute("aria-hidden", "true");
  adjustHandleContainer.dataset.interactive = "false";
  if (adjustBtn) {
    adjustBtn.dataset.active = "false";
    adjustBtn.setAttribute("aria-pressed", "false");
    adjustBtn.textContent = "Edit";
  }
  if (filterSelect) {
    filterSelect.disabled = false;
  }
  pointerState = null;
  showToast("Adjust corners disabled");
  updateFlowUI("preview");
}

function getAdjustGeometry() {
  if (!adjustCanvas || !captureData) return null;
  const containerRect = adjustCanvas.getBoundingClientRect();
  if (!containerRect.width || !containerRect.height) return null;
  const width = captureData.width;
  const height = captureData.height;
  const scale = Math.min(containerRect.width / width, containerRect.height / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const offsetX = (containerRect.width - drawWidth) / 2;
  const offsetY = (containerRect.height - drawHeight) / 2;
  const dpr = window.devicePixelRatio || 1;
  return {
    containerRect,
    width,
    height,
    scale,
    drawWidth,
    drawHeight,
    offsetX,
    offsetY,
    dpr
  };
}

function getAdjustScreenPoints(geometry) {
  if (!geometry || !currentQuad) return [];
  return currentQuad.map((pt) => ({
    x: geometry.offsetX + pt.x * geometry.scale,
    y: geometry.offsetY + pt.y * geometry.scale
  }));
}

function mapClientToImagePoint(clientX, clientY, geometry) {
  if (!geometry) return null;
  const localX = clientX - geometry.containerRect.left;
  const localY = clientY - geometry.containerRect.top;
  const x = (localX - geometry.offsetX) / geometry.scale;
  const y = (localY - geometry.offsetY) / geometry.scale;
  return {
    x: clamp(x, 0, geometry.width),
    y: clamp(y, 0, geometry.height)
  };
}

function findClosestAdjustHandle(clientX, clientY) {
  const geometry = getAdjustGeometry();
  if (!geometry) return null;
  const screenPoints = getAdjustScreenPoints(geometry);
  if (!screenPoints.length) return null;
  const pointerX = clientX - geometry.containerRect.left;
  const pointerY = clientY - geometry.containerRect.top;
  let bestIndex = 0;
  let bestDistance = Infinity;
  screenPoints.forEach((pt, idx) => {
    const dx = pt.x - pointerX;
    const dy = pt.y - pointerY;
    const distance = Math.hypot(dx, dy);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = idx;
    }
  });
  return { index: bestIndex, geometry };
}

function drawAdjustView(geometryOverride = null) {
  if (!adjustActive || !captureData || !currentQuad) return;
  const geometry = geometryOverride ?? getAdjustGeometry();
  if (!geometry) return;
  const { containerRect, width, height, drawWidth, drawHeight, offsetX, offsetY, dpr } = geometry;
  const pixelWidth = Math.max(Math.round(containerRect.width * dpr), 1);
  const pixelHeight = Math.max(Math.round(containerRect.height * dpr), 1);
  ensureCanvasSize(adjustCanvas, pixelWidth, pixelHeight);
  adjustCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  adjustCtx.clearRect(0, 0, containerRect.width, containerRect.height);

  adjustCtx.globalAlpha = 0.85;
  adjustCtx.drawImage(
    captureData.canvas,
    0,
    0,
    width,
    height,
    offsetX,
    offsetY,
    drawWidth,
    drawHeight
  );
  adjustCtx.globalAlpha = 1;
  adjustCtx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  adjustCtx.lineWidth = 2;
  adjustCtx.beginPath();
  const screenPoints = getAdjustScreenPoints(geometry);
  screenPoints.forEach((pt, idx) => {
    if (idx === 0) adjustCtx.moveTo(pt.x, pt.y);
    else adjustCtx.lineTo(pt.x, pt.y);
  });
  adjustCtx.closePath();
  adjustCtx.stroke();

  adjustHandles.forEach((handle, idx) => {
    const pt = screenPoints[idx];
    if (!pt) return;
    handle.style.left = `${(pt.x / containerRect.width) * 100}%`;
    handle.style.top = `${(pt.y / containerRect.height) * 100}%`;
    handle.dataset.state = "ready";
  });
}

function updateQuadPointFromClient(index, clientX, clientY, geometryOverride = null) {
  if (!currentQuad || typeof index !== "number") return;
  if (index < 0 || index >= currentQuad.length) return;
  const geometry = geometryOverride ?? getAdjustGeometry();
  if (!geometry) return;
  const point = mapClientToImagePoint(clientX, clientY, geometry);
  if (!point) return;
  currentQuad[index] = point;
  drawAdjustView(geometry);
  renderPreview();
}

function handleAdjustPointerDown(event) {
  if (!adjustActive) return;
  const index = Number(event.currentTarget.dataset.index);
  pointerState = {
    index,
    pointerId: event.pointerId
  };
  event.currentTarget.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function handleAdjustPointerMove(event) {
  if (!adjustActive || !pointerState) return;
  if (event.pointerId !== pointerState.pointerId) return;
  updateQuadPointFromClient(pointerState.index, event.clientX, event.clientY);
}

function handleAdjustPointerUp(event) {
  if (!pointerState || event.pointerId !== pointerState.pointerId) return;
  event.currentTarget?.releasePointerCapture?.(event.pointerId);
  pointerState = null;
}

function handleAdjustCanvasPointerDown(event) {
  if (!adjustActive || !currentQuad) return;
  const result = findClosestAdjustHandle(event.clientX, event.clientY);
  if (!result) return;
  pointerState = {
    index: result.index,
    pointerId: event.pointerId
  };
  adjustCanvas.setPointerCapture?.(event.pointerId);
  updateQuadPointFromClient(pointerState.index, event.clientX, event.clientY, result.geometry);
  event.preventDefault();
}

function handleAdjustCanvasPointerMove(event) {
  if (!adjustActive || !pointerState) return;
  if (event.pointerId !== pointerState.pointerId) return;
  updateQuadPointFromClient(pointerState.index, event.clientX, event.clientY);
}

function handleAdjustCanvasPointerUp(event) {
  if (!pointerState || event.pointerId !== pointerState.pointerId) return;
  adjustCanvas.releasePointerCapture?.(event.pointerId);
  pointerState = null;
}

adjustHandles.forEach((handle) => {
  handle.addEventListener("pointerdown", handleAdjustPointerDown);
  handle.addEventListener("pointermove", handleAdjustPointerMove);
  handle.addEventListener("pointerup", handleAdjustPointerUp);
  handle.addEventListener("pointercancel", handleAdjustPointerUp);
});

if (adjustCanvas) {
  adjustCanvas.addEventListener("pointerdown", handleAdjustCanvasPointerDown);
  adjustCanvas.addEventListener("pointermove", handleAdjustCanvasPointerMove);
  adjustCanvas.addEventListener("pointerup", handleAdjustCanvasPointerUp);
  adjustCanvas.addEventListener("pointercancel", handleAdjustCanvasPointerUp);
}

function retake(message = "Retake started") {
  if (adjustActive) {
    stopAdjustMode();
  }
  captureData = null;
  defaultQuad = null;
  defaultQuadSize = { width: 0, height: 0 };
  resetLiveDetection();
  switchScreen("live");
  showToast(message);
}

async function saveScan() {
  if (!captureData || !currentQuad) return;
  try {
    const quad = cloneQuad(currentQuad);
    renderPreview();
    const blob = await new Promise((resolve, reject) => {
      if (previewCanvas.toBlob) {
        previewCanvas.toBlob((b) => {
          if (b) resolve(b);
          else reject(new Error("Unable to create blob"));
        }, "image/jpeg", 0.95);
      } else {
        try {
          const dataUrl = previewCanvas.toDataURL("image/jpeg", 0.95);
          const b = dataUrlToBlob(dataUrl);
          resolve(b);
        } catch (err) {
          reject(err);
        }
      }
    });
    const url = URL.createObjectURL(blob);
    const event = new CustomEvent("scan:save", {
      detail: {
        blob,
        url,
        quad
      }
    });
    window.dispatchEvent(event);
    showToast("Scan ready");
    saveBtn.disabled = true;
    saveBtn.setAttribute("aria-disabled", "true");
    window.setTimeout(() => {
      saveBtn.disabled = false;
      saveBtn.setAttribute("aria-disabled", adjustActive ? "true" : "false");
    }, 1200);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    console.error(err);
    showToast("Unable to save scan");
  }
}

function handleResize() {
  if (adjustActive) {
    drawAdjustView();
  }
}

window.addEventListener("resize", handleResize);

filterSelect?.addEventListener("change", (event) => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement)) {
    updateFilterButtons();
    return;
  }
  const mode = select.value;
  if (mode) {
    setFilterMode(mode);
  } else {
    updateFilterButtons();
  }
});
updateFilterButtons();

captureBtn?.addEventListener("click", () => {
  if (manualCaptureInFlight) return;
  void openPreview(false);
});
torchBtn?.addEventListener("click", toggleTorch);
galleryBtn?.addEventListener("click", () => {
  if (!galleryInput) {
    showToast("Document picker unavailable");
    return;
  }
  showToast("Opening document picker");
  galleryInput.click();
});
retakeBtn?.addEventListener("click", () => retake());
autoCaptureBtn?.addEventListener("click", toggleAutoCapture);
adjustBtn?.addEventListener("click", () => {
  if (!adjustActive) startAdjustMode();
  else stopAdjustMode();
});
saveBtn?.addEventListener("click", saveScan);

galleryInput?.addEventListener("change", async (event) => {
  const files = event.target.files;
  if (!files?.length) return;
  await handleFileSelection(files, "gallery");
  event.target.value = "";
});

stageEl?.addEventListener("dragenter", handleDragEnter);
stageEl?.addEventListener("dragleave", handleDragLeave);
stageEl?.addEventListener("dragover", handleDragOver);
stageEl?.addEventListener("drop", handleDrop);

dropZone?.addEventListener("dragleave", handleDragLeave);
dropZone?.addEventListener("dragover", handleDragOver);
dropZone?.addEventListener("drop", handleDrop);

window.addEventListener("dragover", (event) => {
  if (hasFileTransfer(event)) {
    event.preventDefault();
  }
});

window.addEventListener("drop", (event) => {
  if (hasFileTransfer(event)) {
    event.preventDefault();
  }
});

window.addEventListener("dragleave", (event) => {
  if (!hasFileTransfer(event)) return;
  if (event.target === document.documentElement || event.target === document.body) {
    dropDepth = 0;
    setDropZoneActive(false);
  }
});

updateFlowUI("live");

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function loadImageToPreview(src, label = "") {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = async () => {
      try {
        await ensureCvReady();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        captureData = { width: canvas.width, height: canvas.height, imageData, canvas };
        currentQuad =
          detectQuadForImage(imageData) ?? getDefaultQuad(canvas.width, canvas.height);
        renderPreview();
        switchScreen("preview");
        resolve();
      } catch (error) {
        reject(error);
      }
    };
    img.onerror = () => {
      reject(new Error(label ? `Unable to load image: ${label}` : "Unable to load image"));
    };
    img.src = src;
  });
}

function detectQuadForImage(imageData) {
  if (!cvReady) return null;
  const src = cv.matFromImageData(imageData);
  const ratio = imageData.height / imageData.width;
  let targetWidth = Math.min(PROCESS_WIDTH, imageData.width);
  let targetHeight = Math.round(targetWidth * ratio);
  if (targetHeight > imageData.height) {
    targetHeight = imageData.height;
    targetWidth = Math.round(targetHeight / ratio);
  }
  const minDimension = 240;
  if (targetWidth < minDimension && imageData.width >= minDimension) {
    targetWidth = minDimension;
    targetHeight = Math.round(targetWidth * ratio);
  }
  if (targetHeight < minDimension && imageData.height >= minDimension) {
    targetHeight = minDimension;
    targetWidth = Math.round(targetHeight / ratio);
  }
  const resized = new cv.Mat();
  cv.resize(src, resized, new cv.Size(targetWidth, targetHeight), 0, 0, cv.INTER_AREA);
  const quad = detectDocument(resized, targetWidth, targetHeight);
  if (!quad) {
    src.delete();
    resized.delete();
    return null;
  }
  const scaleX = imageData.width / targetWidth;
  const scaleY = imageData.height / targetHeight;
  const mapped = mapDetectionToVideo(quad, scaleX, scaleY);
  src.delete();
  resized.delete();
  return mapped;
}

function dataUrlToBlob(dataUrl) {
  const arr = dataUrl.split(",");
  const mimeMatch = arr[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : "image/png";
  const bstr = atob(arr[1]);
  let n = bstr.length;
  const u8arr = new Uint8Array(n);
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n);
  }
  return new Blob([u8arr], { type: mime });
}

async function init() {
  showToast("Initializing scanner…", 2000);
  await ensureCvReady();
  await startCamera();
  if (ACTIVE_FLAGS.enableClassicDetector) {
    animationHandle = requestAnimationFrame(processFrame);
  }
  showToast("Scanner ready");
}

function cleanup() {
  stopClassicDetection();
  stopCamera();
}

window.addEventListener("beforeunload", cleanup);

init().catch((err) => {
  console.error(err);
  showToast("Failed to initialize scanner");
});
