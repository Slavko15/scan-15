import { DocumentPipeline, DEBUG_VIEWS } from "./pipeline.js";
import { initControls, getDebugViewOptions } from "./controls.js";

const OPENCV_CDN = "https://docs.opencv.org/4.x/";
const TARGET_FPS = 30;
const MIN_FRAME_INTERVAL = 1000 / TARGET_FPS;
const OVERLAY_RECOVERY_FPS = 20;
const DEBUG_RECOVERY_FPS = 15;
const OVERLAY_DROP_FPS = 15;
const DEBUG_DROP_FPS = 12;

const videoEl = document.getElementById("camera");
const overlayCanvas = document.getElementById("overlayCanvas");
const overlayCtx = overlayCanvas.getContext("2d");
const overlaySvg = document.getElementById("overlaySvg");
const overlayContours = document.getElementById("overlayContours");
const overlayCandidates = document.getElementById("overlayCandidates");
const overlayBest = document.getElementById("overlayBestQuad");
const toastEl = document.getElementById("toast");
const runtimeStats = document.getElementById("runtimeStats");
const frameInfo = document.getElementById("frameInfo");
const constraintInfo = document.getElementById("constraintInfo");
const stageTimesEl = document.getElementById("stageTimes");
const debugSelectA = document.getElementById("debugViewA");
const debugSelectB = document.getElementById("debugViewB");
const debugCanvasA = document.getElementById("debugCanvasA");
const debugCanvasB = document.getElementById("debugCanvasB");
const exportFrameBtn = document.getElementById("exportFrameBtn");
const torchToggleBtn = document.getElementById("torchToggle");
const controlSheet = document.getElementById("controlSheet");
const toggleSheetBtn = document.getElementById("toggleSheet");
const controlsContainer = document.getElementById("controlsContainer");
const presetRow = document.getElementById("presetRow");
const resetBtn = document.getElementById("resetControls");
const savePresetBtn = document.getElementById("savePreset");
const loadPresetInput = document.getElementById("loadPreset");
const exportSettingsBtn = document.getElementById("exportSettings");

const pipeline = new DocumentPipeline();
const exportCanvas = document.createElement("canvas");
const debugViewLabels = new Map(DEBUG_VIEWS.map((view) => [view.key, view.label]));

let cvReady = false;
let currentSettings = null;
let controlApi = null;
let cameraStream = null;
let videoTrack = null;
let torchEnabled = false;
let lastFrameTime = 0;
let frameCounter = 0;
let lastStatsAt = performance.now();
let fps = 0;
let overlaysSuspended = false;
let debugSuspended = false;
let lastDiag = null;
let lastTimes = null;
let lastPreset = null;
let toastTimeout = null;

function ensureCanvasSize(canvas, width, height) {
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
}

function hideToast() {
  if (!toastEl) return;
  toastEl.classList.remove("visible");
  toastEl.setAttribute("aria-hidden", "true");
  if (toastTimeout) {
    window.clearTimeout(toastTimeout);
    toastTimeout = null;
  }
}

function showToast(message, { duration = 2600 } = {}) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add("visible");
  toastEl.setAttribute("aria-hidden", "false");
  if (toastTimeout) window.clearTimeout(toastTimeout);
  const timeout = Math.max(1600, duration);
  toastTimeout = window.setTimeout(() => {
    hideToast();
  }, timeout);
}

toastEl?.addEventListener("click", () => hideToast());

function loadOpenCV() {
  if (window.cv && typeof cv.getBuildInformation === "function") {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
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
}

async function fetchPresets() {
  try {
    const response = await fetch("./presets.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (err) {
    console.warn("Unable to load presets", err);
    return [];
  }
}

function toggleSheet() {
  const isOpen = controlSheet.getAttribute("data-open") === "true";
  controlSheet.setAttribute("data-open", String(!isOpen));
  if (toggleSheetBtn) {
    toggleSheetBtn.setAttribute("aria-expanded", String(!isOpen));
    toggleSheetBtn.textContent = !isOpen ? "▼" : "▲";
  }
}

toggleSheetBtn?.addEventListener("click", toggleSheet);

function populateDebugSelect(select) {
  const options = getDebugViewOptions();
  options.forEach((opt) => {
    const option = document.createElement("option");
    option.value = opt.value;
    option.textContent = opt.label;
    select.appendChild(option);
  });
}

populateDebugSelect(debugSelectA);
populateDebugSelect(debugSelectB);

let debugViewA = DEBUG_VIEWS[0]?.key ?? "original";
let debugViewB = DEBUG_VIEWS[7]?.key ?? "quad";

debugSelectA.value = debugViewA;
debugSelectB.value = debugViewB;

debugSelectA.addEventListener("change", (event) => {
  debugViewA = event.target.value;
  const label = debugViewLabels.get(debugViewA) ?? debugViewA;
  showToast(`Debug View A → ${label}`);
});

debugSelectB.addEventListener("change", (event) => {
  debugViewB = event.target.value;
  const label = debugViewLabels.get(debugViewB) ?? debugViewB;
  showToast(`Debug View B → ${label}`);
});

function clearCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  ctx?.clearRect(0, 0, canvas.width, canvas.height);
}

function drawPlaceholder(canvas, messageLines) {
  if (!canvas) return;
  const width = canvas.width || videoEl?.videoWidth || 640;
  const height = canvas.height || videoEl?.videoHeight || 360;
  ensureCanvasSize(canvas, width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const lines = Array.isArray(messageLines)
    ? messageLines
    : String(messageLines ?? "").split("\n");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#0b0d12";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
  const fontSize = Math.min(24, Math.max(14, Math.round(canvas.width / 30)));
  ctx.font = `${fontSize}px "Inter", "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lineHeight = Math.max(fontSize * 1.35, 20);
  const startY = canvas.height / 2 - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, index) => {
    ctx.fillText(line, canvas.width / 2, startY + index * lineHeight);
  });
}

function pointsToSvg(points) {
  return points
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
}

function updateOverlay(result, videoWidth, videoHeight) {
  if (!overlaySvg) return;
  const { overlays } = result;
  if (overlaysSuspended || !currentSettings) {
    overlayContours.innerHTML = "";
    overlayCandidates.innerHTML = "";
    overlayBest.setAttribute("points", "");
    return;
  }

  if (currentSettings.overlays.showContours) {
    const markup = overlays.contours
      .map((contour) => `<polyline points="${pointsToSvg(contour)}"></polyline>`)
      .join("");
    overlayContours.innerHTML = markup;
  } else {
    overlayContours.innerHTML = "";
  }

  if (currentSettings.overlays.showCandidates) {
    const markup = overlays.candidates
      .map((candidate) => {
        const attrs = pointsToSvg(candidate.points);
        const title = currentSettings.overlays.showDiagnostics && candidate.title ? `<title>${candidate.title}</title>` : "";
        return `<polygon points="${attrs}">${title}</polygon>`;
      })
      .join("");
    overlayCandidates.innerHTML = markup;
  } else {
    overlayCandidates.innerHTML = "";
  }

  if (currentSettings.overlays.showBestQuad && overlays.best?.length === 4) {
    overlayBest.setAttribute("points", pointsToSvg(overlays.best));
  } else {
    overlayBest.setAttribute("points", "");
  }
}

function renderEdgesOverlay(edgesMat, videoWidth, videoHeight) {
  if (!overlayCtx) return;
  if (!currentSettings?.overlays.showEdges || overlaysSuspended || !edgesMat) {
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    return;
  }
  ensureCanvasSize(overlayCanvas, videoWidth, videoHeight);
  const rgba = new cv.Mat();
  cv.cvtColor(edgesMat, rgba, cv.COLOR_GRAY2RGBA, 0);
  cv.imshow(overlayCanvas, rgba);
  rgba.delete();
}

function updateStageTimes(times) {
  if (!stageTimesEl) return;
  const entries = Object.entries(times || {});
  stageTimesEl.innerHTML = entries
    .map(([key, value]) => `<span>${key}: ${Number(value || 0).toFixed(1)}ms</span>`)
    .join("");
}

function updateRuntimeStats() {
  const status = [];
  status.push(`FPS: ${fps}`);
  if (overlaysSuspended) status.push("overlays paused");
  if (debugSuspended) status.push("debug paused");
  if (lastPreset) status.push(`preset: ${lastPreset.name}`);
  runtimeStats.textContent = status.join(" · ");

  if (lastDiag && currentSettings?.overlays.showDiagnostics) {
    const rejectionSummary = lastDiag.rejections?.length ? `${lastDiag.rejections.length} rejects` : "no rejects";
    runtimeStats.textContent += ` · ${rejectionSummary}`;
  }
}

function updateFrameInfo(videoWidth, videoHeight) {
  if (!frameInfo) return;
  if (!videoWidth || !videoHeight) {
    frameInfo.textContent = "";
    return;
  }
  frameInfo.innerHTML = `<strong>${videoWidth}×${videoHeight}</strong>`;
}

function updateConstraintsInfo() {
  if (!constraintInfo || !videoTrack) return;
  const settings = videoTrack.getSettings?.() || {};
  const facing = settings.facingMode || "unknown";
  const capabilities = videoTrack.getCapabilities?.() || {};
  const torchCap = capabilities.torch ? "torch" : "no torch";
  constraintInfo.innerHTML = `Facing: <strong>${facing}</strong> · ${torchCap}`;
  const hasTorch = Boolean(capabilities.torch);
  torchToggleBtn.hidden = !hasTorch;
}

function updateTorchState(enabled) {
  torchEnabled = enabled;
  torchToggleBtn.textContent = enabled ? "Torch Off" : "Torch On";
}

torchToggleBtn?.addEventListener("click", async () => {
  if (!videoTrack) return;
  try {
    await videoTrack.applyConstraints({ advanced: [{ torch: !torchEnabled }] });
    updateTorchState(!torchEnabled);
  } catch (err) {
    console.warn("Torch toggle failed", err);
  }
});

function cleanupStream() {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  videoTrack = null;
}

async function startCamera() {
  cleanupStream();
  try {
    const constraints = {
      audio: false,
      video: {
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        facingMode: { ideal: "environment" }
      }
    };
    cameraStream = await navigator.mediaDevices.getUserMedia(constraints);
    videoEl.srcObject = cameraStream;
    videoTrack = cameraStream.getVideoTracks()[0];
    updateConstraintsInfo();
    updateTorchState(false);
  } catch (err) {
    console.error("Camera start failed", err);
  }
}

function updateExportCanvas(mat) {
  if (!mat) return;
  ensureCanvasSize(exportCanvas, mat.cols, mat.rows);
  cv.imshow(exportCanvas, mat);
}

exportFrameBtn?.addEventListener("click", () => {
  if (!exportCanvas.width || !exportCanvas.height) return;
  exportCanvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `scanner-frame-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      document.body.removeChild(a);
    }, 0);
  }, "image/png");
});

function disposeStageMats(stageMats) {
  Object.values(stageMats).forEach((mat) => {
    if (mat && typeof mat.delete === "function") mat.delete();
  });
}

function renderDebugViews(stageMats) {
  const entries = [
    { canvas: debugCanvasA, key: debugViewA },
    { canvas: debugCanvasB, key: debugViewB }
  ];

  if (debugSuspended) {
    const message = [
      "Debug views paused",
      `Need ≥ ${DEBUG_RECOVERY_FPS} FPS (now ${fps})`
    ];
    entries.forEach(({ canvas }) => drawPlaceholder(canvas, message));
    return;
  }

  entries.forEach(({ canvas, key }) => {
    const mat = stageMats?.[key];
    if (!mat || mat.cols === 0 || mat.rows === 0 || mat.isDeleted?.()) {
      const label = debugViewLabels.get(key) ?? key;
      drawPlaceholder(canvas, [label, "No frame data"]);
      return;
    }
    try {
      ensureCanvasSize(canvas, mat.cols, mat.rows);
      cv.imshow(canvas, mat);
    } catch (err) {
      console.error(`Failed to render debug view \"${key}\"`, err);
      const label = debugViewLabels.get(key) ?? key;
      drawPlaceholder(canvas, [label, "Render error"]);
    }
  });
}

function evaluatePerformance() {
  const now = performance.now();
  frameCounter += 1;
  if (now - lastStatsAt >= 1000) {
    fps = Math.round((frameCounter * 1000) / (now - lastStatsAt));
    frameCounter = 0;
    lastStatsAt = now;

    const overlaysActive = currentSettings?.overlays && (
      currentSettings.overlays.showEdges ||
      currentSettings.overlays.showContours ||
      currentSettings.overlays.showCandidates ||
      currentSettings.overlays.showBestQuad
    );

    if (fps < OVERLAY_DROP_FPS && overlaysActive) {
      overlaysSuspended = true;
    } else if (fps >= OVERLAY_RECOVERY_FPS) {
      overlaysSuspended = false;
    }

    const prevDebugSuspended = debugSuspended;
    if (fps < DEBUG_DROP_FPS) {
      debugSuspended = true;
    } else if (fps >= DEBUG_RECOVERY_FPS) {
      debugSuspended = false;
    }

    if (debugSuspended !== prevDebugSuspended) {
      if (debugSuspended) {
        showToast("Debug views paused to maintain frame rate.");
      } else {
        showToast("Debug views resumed.");
      }
    }

    updateRuntimeStats();
  }
}

function processLoop() {
  requestAnimationFrame(processLoop);
  if (!cvReady || !currentSettings) return;
  if (videoEl.readyState < 2) return;

  const now = performance.now();
  if (now - lastFrameTime < MIN_FRAME_INTERVAL) return;
  lastFrameTime = now;

  const videoWidth = videoEl.videoWidth;
  const videoHeight = videoEl.videoHeight;
  if (!videoWidth || !videoHeight) return;
  ensureCanvasSize(overlayCanvas, videoWidth, videoHeight);
  overlaySvg?.setAttribute("viewBox", `0 0 ${videoWidth} ${videoHeight}`);

  try {
    const result = pipeline.process(videoEl, currentSettings);
    if (!result) return;
    lastDiag = result.diag;
    lastTimes = result.times;

    renderEdgesOverlay(result.stageMats.edges, videoWidth, videoHeight);
    updateOverlay(result, videoWidth, videoHeight);
    renderDebugViews(result.stageMats);

    updateExportCanvas(result.stageMats.enhanced || result.stageMats.quad || result.stageMats.original);
    updateStageTimes(result.times);
    updateFrameInfo(videoWidth, videoHeight);
    evaluatePerformance();

    disposeStageMats(result.stageMats);
  } catch (err) {
    console.error("Processing error", err);
  }
}

async function init() {
  const [presets] = await Promise.all([fetchPresets()]);

  controlApi = initControls({
    container: controlsContainer,
    presetRow,
    onChange: (settings) => {
      currentSettings = settings;
    },
    onPresetSelected: (preset) => {
      lastPreset = preset;
      updateRuntimeStats();
    },
    presetDefinitions: presets,
    loadInput: loadPresetInput,
    onReset: () => {
      lastPreset = { name: "Default" };
      updateRuntimeStats();
    }
  });

  lastPreset = presets[0] || { name: "Default" };
  updateRuntimeStats();

  resetBtn?.addEventListener("click", () => controlApi.reset());
  savePresetBtn?.addEventListener("click", () => {
    const name = window.prompt("Preset name", "Custom");
    if (!name) return;
    controlApi.savePreset(name);
  });
  exportSettingsBtn?.addEventListener("click", () => controlApi.exportSettings());

  const openCvStart = performance.now();
  try {
    await loadOpenCV();
  } catch (err) {
    console.error("OpenCV load failed", err);
    showToast("Failed to load OpenCV. Check console for details.", { duration: 4000 });
    runtimeStats.textContent = "OpenCV load failure";
    return;
  }
  cvReady = true;
  const initMs = Math.round(performance.now() - openCvStart);
  let versionLabel = "OpenCV.js";
  if (typeof cv?.getBuildInformation === "function") {
    try {
      const buildInfo = cv.getBuildInformation();
      const match = buildInfo.match(/OpenCV(?:\.js)?\s+([0-9.]+)/);
      if (match?.[1]) {
        versionLabel = `OpenCV.js ${match[1]}`;
      }
    } catch (err) {
      console.warn("Unable to read OpenCV build info", err);
    }
  } else if (cv?.VERSION) {
    const { major, minor, revision } = cv.VERSION;
    if (typeof major === "number") {
      versionLabel = `OpenCV.js ${major}.${minor ?? 0}.${revision ?? 0}`;
    }
  }
  showToast(`${versionLabel} ready in ${initMs}ms`, { duration: 3600 });
  controlApi.setClaheAvailable(typeof cv.createCLAHE === "function");
  await startCamera();
  updateRuntimeStats();
  processLoop();
}

window.addEventListener("beforeunload", cleanupStream);

if (navigator.mediaDevices?.getUserMedia) {
  init();
} else {
  runtimeStats.textContent = "getUserMedia not supported";
}
