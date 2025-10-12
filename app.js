const OPENCV_CDN = "https://docs.opencv.org/4.x/";
const PROCESS_WIDTH = 640;
const FRAME_SAMPLE_INTERVAL = 3;
const MIN_CONFIDENT_FRAMES = 3;
const LOSS_THRESHOLD = 6;
const LOW_FPS_THRESHOLD = 18;
const HAPTIC_LIGHT = 12;
const HAPTIC_SHUTTER = 35;
const QUAD_HISTORY_LIMIT = 6;
const QUAD_RESET_MOVEMENT_PX = 120;
const QUAD_RESET_AREA_RATIO = 0.45;
const QUAD_STABILITY_WINDOW = 4;
const QUAD_STABILITY_THRESHOLD = 22;
const CANNY_LOW_THRESHOLD = 40;
const CANNY_HIGH_THRESHOLD = 110;
const QUAD_MIN_AREA_RATIO = 0.05;
const QUAD_MAX_RECT_DEVIATION = 24;
const AUTO_CAPTURE_HOLD_MS = 650;
const AUTO_CAPTURE_COOLDOWN_MS = 2500;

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
const filterBar = document.getElementById("filterBar");
const filterButtons = document.querySelectorAll("#filterBar [data-filter]");
const filterToggleBtn = document.getElementById("filterToggleBtn");
const filterSummaryEl = filterToggleBtn?.querySelector("[data-filter-summary]");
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
const adjustLabelEl = adjustBtn?.querySelector(".action-label");
const saveBtn = document.getElementById("saveBtn");
const saveSubtitleEl = saveBtn?.querySelector(".action-subtitle");
const liveControls = document.querySelector('.controls-row[data-screen="live"]');
const previewControls = document.querySelector('.controls-row[data-screen="preview"]');
let filterPanelOpen = false;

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

function getFilterLabel(mode) {
  return FILTER_LABELS[mode] ?? FILTER_LABELS[FILTER_MODES.SCAN];
}

function updateFilterSummary() {
  const label = getFilterLabel(currentFilterMode);
  if (filterSummaryEl) {
    filterSummaryEl.textContent = label;
  }
  if (filterToggleBtn) {
    filterToggleBtn.setAttribute("aria-label", `Filter: ${label}`);
  }
}

function setFilterPanelVisible(visible) {
  filterPanelOpen = visible;
  if (!filterBar || !filterToggleBtn) return;
  filterBar.dataset.open = visible ? "true" : "false";
  filterBar.setAttribute("aria-hidden", visible ? "false" : "true");
  filterToggleBtn.dataset.active = visible ? "true" : "false";
  filterToggleBtn.setAttribute("aria-expanded", visible ? "true" : "false");
  if (!visible) {
    filterToggleBtn.blur?.();
  }
}

function toggleFilterPanel() {
  if (adjustActive) return;
  setFilterPanelVisible(!filterPanelOpen);
}

function updateFlowUI(screen) {
  if (scannerApp) {
    scannerApp.dataset.screen = screen;
    if (screen === "preview") {
      scannerApp.dataset.status = "preview";
      if (statusLabel) {
        statusLabel.textContent = adjustActive
          ? "Fine-tune the corners of your scan"
          : "Preview ready — upload or adjust";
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
  if (filterToggleBtn) {
    if (screen !== "preview") {
      filterToggleBtn.disabled = true;
      filterToggleBtn.setAttribute("aria-disabled", "true");
      setFilterPanelVisible(false);
    } else {
      const disabled = adjustActive;
      filterToggleBtn.disabled = disabled;
      filterToggleBtn.setAttribute("aria-disabled", disabled ? "true" : "false");
      if (disabled) {
        setFilterPanelVisible(false);
      }
    }
  }
  if (controlHint) {
    controlHint.textContent =
      screen === "preview"
        ? adjustActive
          ? "Drag each corner to refine the scan, then upload or retrace."
          : "Upload, tweak the area, try filters, or retrace."
        : "Snap a scan, pick a file, or turn on the light.";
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

function resetQuadHistory() {
  quadHistory = [];
  quadStabilityScore = Infinity;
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
  const pulse = (Math.sin(now / (confident ? 720 : 480)) + 1) / 2;
  const strokeColor = confident
    ? `rgba(121, 255, 210, ${0.55 + pulse * 0.3})`
    : `rgba(94, 169, 255, ${0.45 + pulse * 0.3})`;
  const cornerColor = confident
    ? `rgba(121, 255, 210, ${0.6 + pulse * 0.3})`
    : `rgba(94, 169, 255, ${0.55 + pulse * 0.25})`;
  const shadowColor = confident ? "rgba(121, 255, 210, 0.45)" : "rgba(94, 169, 255, 0.35)";

  overlayCtx.save();
  overlayCtx.lineJoin = "round";
  overlayCtx.lineCap = "round";
  overlayCtx.lineWidth = confident ? 3.4 : 2.8;
  overlayCtx.strokeStyle = strokeColor;
  overlayCtx.shadowColor = shadowColor;
  overlayCtx.shadowBlur = 22 * (0.55 + pulse * 0.35);
  overlayCtx.setLineDash([14, 14]);
  overlayCtx.lineDashOffset = -(now / 20);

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
    statusLabel.textContent = "Hold steady — ready to capture";
    if (scannerApp) {
      scannerApp.dataset.status = "ready";
    }
  } else if (calibrating) {
    statusLabel.textContent = "Hold steady while we fine-tune";
    if (scannerApp) {
      scannerApp.dataset.status = "calibrating";
    }
  } else if (lowFps) {
    statusLabel.textContent = "Improving camera clarity…";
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
  confidentFrames = confident ? Math.max(confidentFrames + 1, MIN_CONFIDENT_FRAMES) : 0;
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
  const normalized = new cv.Mat();
  const blurred = new cv.Mat();
  const edges = new cv.Mat();
  const hierarchy = new cv.Mat();
  const contours = new cv.MatVector();

  cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY, 0);
  cv.equalizeHist(gray, normalized);
  cv.GaussianBlur(
    normalized,
    blurred,
    new cv.Size(5, 5),
    1.2,
    1.2,
    cv.BORDER_REPLICATE
  );
  cv.Canny(blurred, edges, CANNY_LOW_THRESHOLD, CANNY_HIGH_THRESHOLD, 3, false);
  const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
  cv.dilate(edges, edges, kernel);
  cv.erode(edges, edges, kernel);
  kernel.delete();
  cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  let bestScore = 0;
  let bestQuad = null;

  for (let i = 0; i < contours.size(); i += 1) {
    const contour = contours.get(i);
    const peri = cv.arcLength(contour, true);
    const approx = new cv.Mat();
    cv.approxPolyDP(contour, approx, 0.02 * peri, true);
    if (approx.rows === 4) {
      const pts = [];
      for (let j = 0; j < 4; j += 1) {
        const point = approx.intPtr(j);
        pts.push({ x: point[0], y: point[1] });
      }
      const ordered = orderClockwise(pts);
      const area = quadArea(ordered);
      const areaRatio = area / (width * height);
      if (areaRatio < QUAD_MIN_AREA_RATIO) {
        approx.delete();
        contour.delete();
        continue;
      }
      const deviation = quadRectangularDeviation(ordered);
      if (deviation > QUAD_MAX_RECT_DEVIATION) {
        approx.delete();
        contour.delete();
        continue;
      }
      const shapeScore = 1 - deviation / QUAD_MAX_RECT_DEVIATION;
      const score = area * shapeScore;
      if (score > bestScore) {
        bestScore = score;
        bestQuad = ordered;
      }
    }
    approx.delete();
    contour.delete();
  }

  gray.delete();
  normalized.delete();
  blurred.delete();
  edges.delete();
  hierarchy.delete();
  contours.delete();

  if (!bestQuad) return null;

  return bestQuad;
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
      const stabilized = updateQuadHistory(quad);
      smoothedQuad = stabilized ?? cloneQuad(quad);
      confidentFrames += 1;
      lostFrames = 0;
    } else {
      lostFrames += 1;
      confidentFrames = 0;
      if (lostFrames >= LOSS_THRESHOLD) {
        smoothedQuad = null;
        resetQuadHistory();
      }
    }
  }

  const stable =
    Number.isFinite(quadStabilityScore) &&
    quadStabilityScore <= QUAD_STABILITY_THRESHOLD;
  const confident =
    Boolean(smoothedQuad && confidentFrames >= MIN_CONFIDENT_FRAMES && stable);
  const calibrating = Boolean(
    smoothedQuad &&
      !confident &&
      (confidentFrames > 0 || Number.isFinite(quadStabilityScore))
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
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, min: 24 }
      }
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
  setFilterPanelVisible(false);
  if (screen === "preview") {
    liveMode = false;
    detectionWorker?.postMessage({ type: "toggle-processing", enabled: false });
    clearAutoCaptureTimer();
    liveScreen.dataset.active = "false";
    liveScreen.hidden = true;
    previewScreen.dataset.active = "true";
    previewScreen.hidden = false;
    if (liveControls) liveControls.hidden = true;
    if (previewControls) previewControls.hidden = false;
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
    previewScreen.hidden = true;
    liveScreen.dataset.active = "true";
    liveScreen.hidden = false;
    if (previewControls) previewControls.hidden = true;
    if (liveControls) liveControls.hidden = false;
    if (adjustBtn) {
      adjustBtn.dataset.active = "false";
      adjustBtn.setAttribute("aria-pressed", "false");
    }
    if (adjustLabelEl) {
      adjustLabelEl.textContent = "Edit area";
    }
    if (saveSubtitleEl) {
      saveSubtitleEl.textContent = "Save the enhanced image";
    }
    adjustCanvas.dataset.active = "false";
    adjustCanvas.setAttribute("aria-hidden", "true");
    adjustHandleContainer.setAttribute("aria-hidden", "true");
    adjustHandleContainer.dataset.interactive = "false";
    adjustActive = false;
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
  if (!filterButtons?.length) return;
  filterButtons.forEach((btn) => {
    const active = btn.dataset.filter === currentFilterMode;
    btn.dataset.active = active ? "true" : "false";
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  updateFilterSummary();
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

  const normalized = new cv.Mat();
  if (typeof cv.createCLAHE === "function") {
    const clahe = cv.createCLAHE(2.0, new cv.Size(8, 8));
    clahe.apply(gray, normalized);
    clahe.delete();
  } else {
    cv.equalizeHist(gray, normalized);
  }

  const blurred = new cv.Mat();
  cv.GaussianBlur(normalized, blurred, new cv.Size(3, 3), 0, 0, cv.BORDER_REPLICATE);

  const binary = new cv.Mat();
  cv.adaptiveThreshold(
    blurred,
    binary,
    255,
    cv.ADAPTIVE_THRESH_GAUSSIAN_C,
    cv.THRESH_BINARY,
    15,
    4
  );

  const cleaned = new cv.Mat();
  cv.medianBlur(binary, cleaned, 3);

  const result = new cv.Mat();
  cv.cvtColor(cleaned, result, cv.COLOR_GRAY2RGBA, 0);

  gray.delete();
  normalized.delete();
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
  cv.bilateralFilter(enhanced, smoothed, 7, 50, 50, cv.BORDER_DEFAULT);

  const result = new cv.Mat();
  cv.cvtColor(smoothed, result, cv.COLOR_GRAY2RGBA, 0);

  gray.delete();
  enhanced.delete();
  smoothed.delete();

  return result;
}

function applyPhotoFilter(src) {
  const result = src.clone();

  const smooth = new cv.Mat();
  cv.bilateralFilter(result, smooth, 9, 75, 75, cv.BORDER_DEFAULT);
  cv.addWeighted(result, 1.1, smooth, -0.1, 0, result);
  smooth.delete();

  const ycrcb = new cv.Mat();
  cv.cvtColor(result, ycrcb, cv.COLOR_RGBA2YCrCb, 0);
  const channels = new cv.MatVector();
  cv.split(ycrcb, channels);
  const y = channels.get(0);
  if (typeof cv.createCLAHE === "function") {
    const clahe = cv.createCLAHE(2.0, new cv.Size(8, 8));
    clahe.apply(y, y);
    clahe.delete();
  } else {
    cv.equalizeHist(y, y);
  }
  channels.set(0, y);
  cv.merge(channels, ycrcb);
  cv.cvtColor(ycrcb, result, cv.COLOR_YCrCb2RGBA, 0);

  y.delete();
  channels.delete();
  ycrcb.delete();

  return result;
}

function applyFilterForMode(src, mode) {
  switch (mode) {
    case FILTER_MODES.COLOR:
      return src.clone();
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
  setFilterPanelVisible(false);
  if (adjustBtn) {
    adjustBtn.dataset.active = "true";
    adjustBtn.setAttribute("aria-pressed", "true");
  }
  if (adjustLabelEl) {
    adjustLabelEl.textContent = "Done editing";
  }
  if (saveSubtitleEl) {
    saveSubtitleEl.textContent = "Finish editing to upload";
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
  }
  if (adjustLabelEl) {
    adjustLabelEl.textContent = "Edit area";
  }
  if (saveSubtitleEl) {
    saveSubtitleEl.textContent = "Save the enhanced image";
  }
  pointerState = null;
  showToast("Adjust corners disabled");
  updateFlowUI("preview");
}

function drawAdjustView() {
  if (!adjustActive || !captureData) return;
  const containerRect = adjustCanvas.getBoundingClientRect();
  if (!containerRect.width || !containerRect.height) return;
  const width = captureData.width;
  const height = captureData.height;
  ensureCanvasSize(adjustCanvas, containerRect.width * (window.devicePixelRatio || 1), containerRect.height * (window.devicePixelRatio || 1));
  const dpr = window.devicePixelRatio || 1;
  adjustCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  adjustCtx.clearRect(0, 0, containerRect.width, containerRect.height);

  const scale = Math.min(containerRect.width / width, containerRect.height / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const offsetX = (containerRect.width - drawWidth) / 2;
  const offsetY = (containerRect.height - drawHeight) / 2;

  adjustCtx.globalAlpha = 0.85;
  adjustCtx.drawImage(captureData.canvas, 0, 0, width, height, offsetX, offsetY, drawWidth, drawHeight);
  adjustCtx.globalAlpha = 1;
  adjustCtx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  adjustCtx.lineWidth = 2;
  adjustCtx.beginPath();
  currentQuad.forEach((pt, idx) => {
    const x = offsetX + pt.x * scale;
    const y = offsetY + pt.y * scale;
    if (idx === 0) adjustCtx.moveTo(x, y);
    else adjustCtx.lineTo(x, y);
  });
  adjustCtx.closePath();
  adjustCtx.stroke();

  adjustHandles.forEach((handle, idx) => {
    const pt = currentQuad[idx];
    const x = offsetX + pt.x * scale;
    const y = offsetY + pt.y * scale;
    handle.style.left = `${(x / containerRect.width) * 100}%`;
    handle.style.top = `${(y / containerRect.height) * 100}%`;
    handle.dataset.state = "ready";
  });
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
  const containerRect = adjustCanvas.getBoundingClientRect();
  const width = captureData.width;
  const height = captureData.height;
  const scale = Math.min(containerRect.width / width, containerRect.height / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const offsetX = (containerRect.width - drawWidth) / 2;
  const offsetY = (containerRect.height - drawHeight) / 2;
  const x = (event.clientX - containerRect.left - offsetX) / scale;
  const y = (event.clientY - containerRect.top - offsetY) / scale;
  currentQuad[pointerState.index] = {
    x: Math.min(Math.max(x, 0), width),
    y: Math.min(Math.max(y, 0), height)
  };
  drawAdjustView();
  renderPreview();
}

function handleAdjustPointerUp(event) {
  if (!pointerState || event.pointerId !== pointerState.pointerId) return;
  event.currentTarget?.releasePointerCapture?.(event.pointerId);
  pointerState = null;
}

adjustHandles.forEach((handle) => {
  handle.addEventListener("pointerdown", handleAdjustPointerDown);
  handle.addEventListener("pointermove", handleAdjustPointerMove);
  handle.addEventListener("pointerup", handleAdjustPointerUp);
  handle.addEventListener("pointercancel", handleAdjustPointerUp);
});

function retake(message = "Retake started") {
  if (adjustActive) {
    stopAdjustMode();
  }
  captureData = null;
  defaultQuad = null;
  defaultQuadSize = { width: 0, height: 0 };
  resetLiveDetection();
  setFilterPanelVisible(false);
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

filterButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const mode = button.dataset.filter;
    if (mode) {
      setFilterMode(mode);
    }
  });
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
filterToggleBtn?.addEventListener("click", toggleFilterPanel);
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
