import {
  orderQuad,
  quadSane,
} from './geometry.js';
import { RECEIPT_FIXTURES, buildFixtureQuad } from './receipt-fixtures.js';

(() => {
  const OPENCV_BASES = [
    { base: '/opencv-simd/', script: 'opencv-simd-mt.js', label: 'simd+threads' },
    { base: '/opencv-simd/', script: 'opencv-simd.js', label: 'simd' },
    { base: 'https://docs.opencv.org/4.x/', script: 'opencv.js', label: 'baseline' },
  ];

  const VIDEO_W = 1920;
  const VIDEO_H = 1080;
  const DETECTION_INTERVAL_MS = 130;
  const DOWNSCALE = 0.7;
  const DEVICE_MOTION_THRESHOLD = 3.25; // tuned for iPhone 14 Pro walking
  const STATUS_RESET_MS = 1200;
  const DOWNLOAD_RETRY_DELAY = 120;
  const CAPTURE_DEBOUNCE_MS = 400;
  const MAX_LONG_SIDE = 3508;
  const AUTO_SCALE = 1.5;
  const RECEIPT_MODE = true;
  const OUTPUT_WIDTH = 1240;
  const MAX_OUTPUT_HEIGHT = 6000;
  const PAD = 40;
  const TELEMETRY_PREFIX = '[scan]';
  const HANDLE_RADIUS = 24;

  const els = {
    video: document.getElementById('video'),
    view: document.getElementById('view'),
    overlay: document.getElementById('overlay'),
    binary: document.getElementById('binary'),
    result: document.getElementById('result'),
    btnStart: document.getElementById('btnStart'),
    btnTorch: document.getElementById('btnTorch'),
    btnScan: document.getElementById('btnScan'),
    btnDownload: document.getElementById('btnDownload'),
    btnStop: document.getElementById('btnStop'),
    btnAdjust: document.getElementById('btnAdjust'),
    btnResetAdjust: document.getElementById('btnResetAdjust'),
    status: document.getElementById('status'),
    fmt: document.getElementById('fmt'),
    preset: document.getElementById('preset'),
    toggleBW: document.getElementById('toggleBW'),
    adjustHint: document.getElementById('adjustHint'),
  };
  const viewCtx = els.view.getContext('2d');
  const overlayCtx = els.overlay.getContext('2d');
  const resultCtx = els.result.getContext('2d');

  const state = {
    stream: null,
    track: null,
    torchOn: false,
    detectorWorker: null,
    detectorReady: false,
    detectionPending: false,
    detectionFrameHandle: null,
    detectionLastTs: 0,
    detectionConfidence: 0,
    autoQuad: null,
    bestQuad: null,
    manualQuad: null,
    manualEnabled: false,
    manualDragIndex: -1,
    captureInProgress: false,
    lastCaptureAt: 0,
    processorWorker: null,
    statusTimer: null,
    deviceMotion: { magnitude: 0, lastUpdate: 0 },
    bwEnabled: true,
    preset: 'scanner',
    detectionSize: { width: 0, height: 0 },
    binaryOffscreen: false,
    hasSIMD: false,
    autoShowManual: false,
    fixture: null,
    captureCanvas: null,
    captureCtx: null,
    useImageDataForDetection: false,
  };

  function logEvent(event, detail) {
    if (typeof detail !== 'undefined') {
      console.info(`${TELEMETRY_PREFIX} ${event}`, detail);
    } else {
      console.info(`${TELEMETRY_PREFIX} ${event}`);
    }
  }

  function setButtons(running) {
    const hasFixture = Boolean(state.fixture);
    const active = running || hasFixture;
    els.btnStart.disabled = active;
    els.btnStop.disabled = !running || hasFixture;
    els.btnTorch.disabled = !state.track || hasFixture;
    const canCapture = active && !!state.bestQuad && !state.captureInProgress;
    els.btnScan.disabled = !canCapture;
    els.btnAdjust.disabled = !active;
    els.btnResetAdjust.disabled = !active || (!state.manualEnabled && !state.manualQuad);
  }

  function flashStatus(text) {
    els.status.textContent = text;
    if (state.statusTimer) clearTimeout(state.statusTimer);
    state.statusTimer = setTimeout(() => {
      els.status.textContent = 'Ready';
    }, STATUS_RESET_MS);
  }

  async function loadOpenCV(onReady) {
    for (const variant of OPENCV_BASES) {
      if (variant.base.startsWith('/') && typeof window !== 'undefined' && !window.location.pathname.includes(variant.base)) {
        // Skip local variants if not hosted.
        continue;
      }
      try {
        await new Promise((resolve, reject) => {
          if (window.cv && cv.getBuildInformation) {
            resolve();
            return;
          }
          window.Module = {
            locateFile: (path) => path.endsWith('.wasm') ? `${variant.base}${path}` : `${variant.base}${path}`,
            onRuntimeInitialized() { resolve(); },
          };
          const script = document.createElement('script');
          script.src = `${variant.base}${variant.script}`;
          script.async = true;
          script.onerror = () => reject(new Error(`Failed to load ${variant.script}`));
          document.head.appendChild(script);
        });
        state.hasSIMD = variant.label !== 'baseline';
        logEvent('opencv-ready', { variant: variant.label });
        if (typeof onReady === 'function') onReady();
        return;
      } catch (err) {
        logEvent('opencv-variant-failed', { variant: variant.label, error: err?.message });
      }
    }
    throw new Error('Unable to load OpenCV.js');
  }

  function ensureDetectorWorker() {
    if (state.detectorWorker) return;
    state.detectorWorker = new Worker('detector.worker.js', { type: 'module' });
    state.detectorWorker.addEventListener('message', (event) => {
      const { type, data } = event.data || {};
      if (type === 'ready') {
        state.detectorReady = true;
        logEvent('detector-ready', data);
      } else if (type === 'detection') {
        handleDetectionResult(data);
      } else if (type === 'log') {
        logEvent(`detector:${data.event}`, data.detail);
      } else if (type === 'error') {
        console.error('Detector error', data?.error);
        if (data?.recoverable && data?.reason === 'bitmap-processing-unsupported') {
          state.useImageDataForDetection = true;
          logEvent('detector-fallback', { reason: data.reason });
          state.detectionPending = false;
          scheduleDetectionFrame();
          return;
        }
        state.detectionPending = false;
      }
      if (type === 'detection') {
        state.detectionPending = false;
      }
    });
    setButtons(Boolean(state.stream));
    if (state.autoShowManual && !state.manualEnabled) {
      els.adjustHint.hidden = false;
      els.btnAdjust.classList.add('scan-btn--attention');
    } else if (!state.manualEnabled) {
      els.adjustHint.hidden = true;
      els.btnAdjust.classList.remove('scan-btn--attention');
    }
    scheduleDetectionFrame();
  }

  function drawDetectionOverlay(quad) {
    overlayCtx.clearRect(0, 0, els.overlay.width, els.overlay.height);
    const hasViewSize = els.view.width > 0 && els.view.height > 0;
    if (state.fixture?.image && hasViewSize) {
      try {
        viewCtx.drawImage(state.fixture.image, 0, 0, els.view.width, els.view.height);
      } catch (err) {
        console.warn('fixture draw failed', err);
        viewCtx.clearRect(0, 0, els.view.width, els.view.height);
      }
    } else if (hasViewSize && els.video.readyState >= 2 && !els.video.paused && !els.video.ended) {
      try {
        viewCtx.drawImage(els.video, 0, 0, els.view.width, els.view.height);
      } catch (err) {
        viewCtx.clearRect(0, 0, els.view.width, els.view.height);
      }
    } else {
      viewCtx.clearRect(0, 0, els.view.width, els.view.height);
    }
    if (!quad || quad.length !== 4) return;
    const ctx = overlayCtx;
    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = state.manualEnabled ? 'rgba(56, 189, 248, 0.9)' : 'rgba(255,221,0,0.95)';
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let i = 1; i < quad.length; i += 1) {
      ctx.lineTo(quad[i].x, quad[i].y);
    }
    ctx.closePath();
    ctx.stroke();
    if (state.manualEnabled) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.font = '16px "Inter", sans-serif';
      ctx.fillText('Manual crop', 12, 24);
      drawHandles(quad);
    } else {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
      ctx.font = '16px "Inter", sans-serif';
      ctx.fillText(`Auto • ${(state.detectionConfidence * 100).toFixed(0)}%`, 12, 24);
    }
    ctx.restore();
  }

  function drawHandles(quad) {
    const ctx = overlayCtx;
    ctx.save();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.95)';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    quad.forEach((pt, idx) => {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 14px "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), pt.x, pt.y);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.95)';
    });
    ctx.restore();
  }

  function ensureProcessorWorker() {
    if (state.processorWorker) return;
    state.processorWorker = new Worker('processing.worker.js', { type: 'module' });
    state.processorWorker.addEventListener('message', (event) => {
      const { type, data } = event.data || {};
      if (type === 'processed') {
        handleProcessedCapture(data);
      } else if (type === 'error') {
        console.error('Processing worker error', data.error);
        flashStatus('Processing failed — try again');
        state.captureInProgress = false;
        setButtons(Boolean(state.stream));
      }
    });
  }

  function destroyWorkers() {
    if (state.detectorWorker) {
      state.detectorWorker.terminate();
      state.detectorWorker = null;
    }
    if (state.processorWorker) {
      state.processorWorker.terminate();
      state.processorWorker = null;
    }
    state.detectorReady = false;
  }

  function updateOverlaySize(width, height) {
    if (!width || !height) return;
    els.view.width = width;
    els.view.height = height;
    els.overlay.width = width;
    els.overlay.height = height;
  }

  function ensureCaptureCanvas(width, height) {
    if (!width || !height) return;
    if (!state.captureCanvas) {
      state.captureCanvas = document.createElement('canvas');
      state.captureCtx = state.captureCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!state.captureCtx) return;
    if (state.captureCanvas.width !== width || state.captureCanvas.height !== height) {
      state.captureCanvas.width = width;
      state.captureCanvas.height = height;
    }
  }

  function captureFrameImageData() {
    if (!state.captureCtx || !state.captureCanvas) return null;
    if (!state.captureCanvas.width || !state.captureCanvas.height) return null;
    try {
      state.captureCtx.drawImage(els.video, 0, 0, state.captureCanvas.width, state.captureCanvas.height);
      return state.captureCtx.getImageData(0, 0, state.captureCanvas.width, state.captureCanvas.height);
    } catch (err) {
      console.error('Failed to read frame for detection', err);
      return null;
    }
  }

  async function loadFixtureFromQuery() {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const fixtureName = params.get('fixture');
    if (!fixtureName) return null;
    const fixtureConfig = RECEIPT_FIXTURES[fixtureName];
    if (!fixtureConfig) {
      flashStatus(`Unknown fixture: ${fixtureName}`);
      return null;
    }
    const image = new Image();
    image.decoding = 'async';
    image.src = fixtureConfig.src || `tests/${fixtureName}`;
    try {
      await image.decode();
    } catch (err) {
      console.error('Failed to load fixture image', err);
      flashStatus('Fixture failed to load');
      return null;
    }

    state.fixture = {
      name: fixtureName,
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      quad: buildFixtureQuad(fixtureName, image.naturalWidth, image.naturalHeight),
    };
    els.video.style.display = 'none';
    updateOverlaySize(state.fixture.width, state.fixture.height);
    state.bestQuad = state.fixture.quad.map((p) => ({ ...p }));
    state.autoQuad = state.bestQuad.map((p) => ({ ...p }));
    state.detectionConfidence = 1;
    state.detectionSize = { width: state.fixture.width, height: state.fixture.height };
    drawDetectionOverlay(state.bestQuad);
    setButtons(true);
    els.status.textContent = `Fixture: ${fixtureName}`;
    flashStatus('Fixture ready — adjust or capture');
    logEvent('fixture-loaded', { name: fixtureName });
    ensureProcessorWorker();
    return state.fixture;
  }

  function scheduleDetectionFrame() {
    if (!state.stream || !state.detectorWorker) return;
    if (state.detectionPending) return;
    const now = performance.now();
    if (now - state.detectionLastTs < DETECTION_INTERVAL_MS) return;
    if (state.deviceMotion.magnitude > DEVICE_MOTION_THRESHOLD && (now - state.deviceMotion.lastUpdate) < 250) {
      return;
    }
    if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) {
      setTimeout(() => captureFrameForDetection(), 0);
      state.detectionLastTs = now;
      return;
    }
    if (state.detectionFrameHandle) {
      els.video.cancelVideoFrameCallback(state.detectionFrameHandle);
    }
    state.detectionFrameHandle = els.video.requestVideoFrameCallback((_ts, metadata) => {
      state.detectionFrameHandle = null;
      state.detectionLastTs = performance.now();
      captureFrameForDetection(metadata?.mediaTime ?? 0);
    });
  }

  function captureFrameForDetection(mediaTime = 0) {
    if (!state.detectorWorker || state.detectionPending) return;
    state.detectionPending = true;

    const postImageData = () => {
      const frameData = captureFrameImageData();
      if (!frameData) {
        state.detectionPending = false;
        return;
      }
      try {
        state.detectorWorker.postMessage({
          type: 'frame',
          imageData: frameData,
          width: frameData.width,
          height: frameData.height,
          config: {
            downscale: DOWNSCALE,
            receiptMode: RECEIPT_MODE,
            hasSIMD: state.hasSIMD,
            manualOverride: state.manualEnabled,
          },
          mediaTime,
        }, [frameData.data.buffer]);
      } catch (err) {
        console.error('Failed to post ImageData for detection', err);
        state.detectionPending = false;
      }
    };

    if (state.useImageDataForDetection) {
      postImageData();
      return;
    }

    createImageBitmap(els.video).then((bitmap) => {
      const width = bitmap.width;
      const height = bitmap.height;
      state.detectorWorker.postMessage({
        type: 'frame',
        bitmap,
        width,
        height,
        config: {
          downscale: DOWNSCALE,
          receiptMode: RECEIPT_MODE,
          hasSIMD: state.hasSIMD,
          manualOverride: state.manualEnabled,
        },
        mediaTime,
      }, [bitmap]);
    }).catch((err) => {
      console.error('Failed to create ImageBitmap for detection', err);
      state.useImageDataForDetection = true;
      postImageData();
    });
  }

  function handleOverlayPointerMove(event) {
    if (!state.manualEnabled || state.manualDragIndex === -1 || !state.manualQuad) return;
    const point = overlayPointFromEvent(event);
    const width = els.overlay.width;
    const height = els.overlay.height;
    const clamped = {
      x: Math.min(Math.max(point.x, 0), width),
      y: Math.min(Math.max(point.y, 0), height),
    };
    state.manualQuad[state.manualDragIndex] = clamped;
    const ordered = orderQuad(state.manualQuad);
    if (quadSane(ordered)) {
      const closestIndex = ordered.reduce((acc, pt, idx) => {
        const d = Math.hypot(pt.x - clamped.x, pt.y - clamped.y);
        if (d < acc.dist) return { idx, dist: d };
        return acc;
      }, { idx: state.manualDragIndex, dist: Infinity }).idx;
      state.manualDragIndex = closestIndex;
      state.manualQuad = ordered.map((p) => ({ ...p }));
      state.bestQuad = state.manualQuad.map((p) => ({ ...p }));
    }
    drawDetectionOverlay(state.manualQuad);
    setButtons(Boolean(state.stream));
    event.preventDefault();
  }

  function handleOverlayPointerUp(event) {
    if (state.manualDragIndex !== -1) {
      els.overlay.releasePointerCapture(event.pointerId);
    }
    state.manualDragIndex = -1;
    els.overlay.classList.remove('scan-overlay--dragging');
  }

  function handleDetectionResult(payload) {
    const { bestQuad, confidence, autoQuad, detectionSize, showManualHint, smoothQuad } = payload;
    state.detectionConfidence = confidence ?? 0;
    state.detectionSize = detectionSize || state.detectionSize;
    const autoChoice = smoothQuad || autoQuad || bestQuad;
    state.autoQuad = autoChoice ? autoChoice.map((p) => ({ ...p })) : null;
    state.autoShowManual = Boolean(showManualHint);
    if (!state.manualEnabled) {
      state.bestQuad = state.autoQuad ? state.autoQuad.map((p) => ({ ...p })) : null;
    }
    if (state.manualEnabled && !state.manualQuad && bestQuad) {
      state.manualQuad = bestQuad.map((p) => ({ ...p }));
    }
    const overlayQuad = state.manualEnabled ? state.manualQuad : (smoothQuad || state.autoQuad);
    drawDetectionOverlay(overlayQuad);
    setButtons(Boolean(state.stream));
    if (state.autoShowManual && !state.manualEnabled) {
      els.adjustHint.hidden = false;
      els.btnAdjust.classList.add('scan-btn--attention');
    } else if (!state.manualEnabled) {
      els.adjustHint.hidden = true;
      els.btnAdjust.classList.remove('scan-btn--attention');
    }
    scheduleDetectionFrame();
  }

  function enableManualAdjust() {
    if (!state.manualEnabled) {
      state.manualEnabled = true;
      els.overlay.classList.add('scan-overlay--active');
      els.adjustHint.hidden = false;
      els.btnAdjust.textContent = 'Auto detect';
      els.btnAdjust.classList.remove('scan-btn--attention');
      if (state.bestQuad) {
        state.manualQuad = state.bestQuad.map((p) => ({ ...p }));
      } else {
        const width = els.overlay.width;
        const height = els.overlay.height;
        const margin = Math.min(width, height) * 0.15;
        state.manualQuad = orderQuad([
          { x: margin, y: margin },
          { x: width - margin, y: margin },
          { x: width - margin, y: height - margin },
          { x: margin, y: height - margin },
        ]);
      }
    } else {
      state.manualEnabled = false;
      state.manualQuad = null;
      state.bestQuad = state.autoQuad ? state.autoQuad.map((p) => ({ ...p })) : null;
      els.overlay.classList.remove('scan-overlay--active');
      els.adjustHint.hidden = !state.autoShowManual;
      els.btnAdjust.textContent = 'Adjust shape';
      if (!state.autoShowManual) {
        els.btnAdjust.classList.remove('scan-btn--attention');
      }
    }
    state.bestQuad = state.manualEnabled ? state.manualQuad?.map((p) => ({ ...p })) : state.bestQuad;
    drawDetectionOverlay(state.manualEnabled ? state.manualQuad : state.bestQuad);
    setButtons(Boolean(state.stream));
  }

  function resetManualAdjust() {
    if (state.manualEnabled) {
      if (state.autoQuad) {
        state.manualQuad = state.autoQuad.map((p) => ({ ...p }));
      } else {
        const width = els.overlay.width;
        const height = els.overlay.height;
        const margin = Math.min(width, height) * 0.15;
        state.manualQuad = orderQuad([
          { x: margin, y: margin },
          { x: width - margin, y: margin },
          { x: width - margin, y: height - margin },
          { x: margin, y: height - margin },
        ]);
      }
      state.bestQuad = state.manualQuad.map((p) => ({ ...p }));
    } else {
      state.manualQuad = null;
      state.bestQuad = state.autoQuad ? state.autoQuad.map((p) => ({ ...p })) : null;
    }
    drawDetectionOverlay(state.manualEnabled ? state.manualQuad : state.bestQuad);
  }

  function overlayPointFromEvent(event) {
    const rect = els.overlay.getBoundingClientRect();
    const scaleX = els.overlay.width / rect.width;
    const scaleY = els.overlay.height / rect.height;
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    return { x, y };
  }

  function handleOverlayPointerDown(event) {
    if (!state.manualEnabled || !state.manualQuad) return;
    const point = overlayPointFromEvent(event);
    const { manualQuad } = state;
    let closest = -1;
    let minDist = Infinity;
    manualQuad.forEach((pt, idx) => {
      const dist = Math.hypot(pt.x - point.x, pt.y - point.y);
      if (dist < minDist) {
        minDist = dist;
        closest = idx;
      }
    });
    if (closest !== -1 && minDist <= HANDLE_RADIUS * 1.6) {
      state.manualDragIndex = closest;
      els.overlay.setPointerCapture(event.pointerId);
      els.overlay.classList.add('scan-overlay--dragging');
      event.preventDefault();
      event.stopPropagation();
      if ('vibrate' in navigator) navigator.vibrate(10);
    }
  }

  function handleOverlayPointerMove(event) {
    if (!state.manualEnabled || state.manualDragIndex === -1 || !state.manualQuad) return;
    const point = overlayPointFromEvent(event);
    const width = els.overlay.width;
    const height = els.overlay.height;
    const clamped = {
      x: Math.min(Math.max(point.x, 0), width),
      y: Math.min(Math.max(point.y, 0), height),
    };
    state.manualQuad[state.manualDragIndex] = clamped;
    const ordered = orderQuad(state.manualQuad);
    if (quadSane(ordered)) {
      const closestIndex = ordered.reduce((acc, pt, idx) => {
        const d = Math.hypot(pt.x - clamped.x, pt.y - clamped.y);
        if (d < acc.dist) return { idx, dist: d };
        return acc;
      }, { idx: state.manualDragIndex, dist: Infinity }).idx;
      state.manualDragIndex = closestIndex;
      state.manualQuad = ordered.map((p) => ({ ...p }));
      state.bestQuad = state.manualQuad.map((p) => ({ ...p }));
    }
    drawDetectionOverlay(state.manualQuad);
    setButtons(Boolean(state.stream));
    event.preventDefault();
  }

  function handleOverlayPointerUp(event) {
    if (state.manualDragIndex !== -1) {
      els.overlay.releasePointerCapture(event.pointerId);
    }
    state.manualDragIndex = -1;
    els.overlay.classList.remove('scan-overlay--dragging');
  }

  async function startCamera() {
    stopCamera();
    ensureDetectorWorker();
    ensureProcessorWorker();

    const constraints = {
      audio: false,
      video: {
        facingMode: 'environment',
        width: { ideal: VIDEO_W },
        height: { ideal: VIDEO_H },
      },
    };
    state.stream = await navigator.mediaDevices.getUserMedia(constraints);
    els.video.srcObject = state.stream;
    state.track = state.stream.getVideoTracks()[0];
    await els.video.play();

    const vw = els.video.videoWidth || VIDEO_W;
    const vh = els.video.videoHeight || VIDEO_H;
    updateOverlaySize(vw, vh);
    els.binary.width = vw;
    els.binary.height = vh;
    els.result.width = vw;
    els.result.height = vh;
    ensureCaptureCanvas(vw, vh);

    if ('transferControlToOffscreen' in els.binary && !state.binaryOffscreen) {
      const offscreen = els.binary.transferControlToOffscreen();
      state.detectorWorker.postMessage({
        type: 'init-canvas',
        canvas: offscreen,
      }, [offscreen]);
      state.binaryOffscreen = true;
    }

    state.detectorWorker.postMessage({
      type: 'configure',
      config: {
        downscale: DOWNSCALE,
        receiptMode: RECEIPT_MODE,
        canvasSize: { width: vw, height: vh },
      },
    });

    const caps = state.track?.getCapabilities?.() ?? {};
    els.btnTorch.disabled = !caps.torch;

    logEvent('camera-started', { width: vw, height: vh });
    state.detectionLastTs = 0;
    state.detectionPending = false;
    scheduleDetectionFrame();
  }

  function stopCamera() {
    if (state.detectionFrameHandle && 'cancelVideoFrameCallback' in els.video) {
      els.video.cancelVideoFrameCallback(state.detectionFrameHandle);
    }
    state.detectionFrameHandle = null;
    if (state.stream) {
      state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
      state.track = null;
    }
    state.bestQuad = null;
    state.autoQuad = null;
    state.manualQuad = null;
    state.manualEnabled = false;
    els.overlay.classList.remove('scan-overlay--active');
    els.adjustHint.hidden = true;
    els.btnAdjust.textContent = 'Adjust shape';
    viewCtx.clearRect(0, 0, els.view.width, els.view.height);
    overlayCtx.clearRect(0, 0, els.overlay.width, els.overlay.height);
    logEvent('camera-stopped');
  }

  function handleDetectionLoop() {
    if (state.stream) {
      scheduleDetectionFrame();
    }
    requestAnimationFrame(handleDetectionLoop);
  }

  async function toggleTorch() {
    if (!state.track?.applyConstraints) return;
    state.torchOn = !state.torchOn;
    try {
      await state.track.applyConstraints({ advanced: [{ torch: state.torchOn }] });
      logEvent('torch-toggle', { enabled: state.torchOn });
    } catch (err) {
      console.warn('Torch toggle failed', err);
      state.torchOn = !state.torchOn;
    }
  }

  async function captureAndCrop() {
    const now = Date.now();
    if (state.captureInProgress || now - state.lastCaptureAt < CAPTURE_DEBOUNCE_MS) return;
    if (!state.bestQuad) {
      flashStatus('No document detected — hold steady.');
      return;
    }
    state.captureInProgress = true;
    state.lastCaptureAt = now;

    let bitmap;
    try {
      if (state.fixture?.image) {
        bitmap = await createImageBitmap(state.fixture.image);
      } else if (state.track && 'ImageCapture' in window) {
        const ic = new ImageCapture(state.track);
        const blob = await ic.takePhoto();
        bitmap = await createImageBitmap(blob);
      } else {
        bitmap = await createImageBitmap(els.video);
      }
    } catch (err) {
      console.error('capture failed', err);
      flashStatus('Capture failed — try again');
      state.captureInProgress = false;
      return;
    }

    const quad = state.bestQuad.map((p) => ({ ...p }));
    ensureProcessorWorker();
    state.processorWorker.postMessage({
      type: 'process',
      bitmap,
      quad,
      previewSize: { width: els.view.width, height: els.view.height },
      options: {
        receiptMode: RECEIPT_MODE,
        outputWidth: OUTPUT_WIDTH,
        maxOutputHeight: MAX_OUTPUT_HEIGHT,
        padding: PAD,
        useA4: state.preset === 'photo' ? false : false,
        autoScale: AUTO_SCALE,
        maxLongSide: MAX_LONG_SIDE,
        preset: state.preset,
        blackWhite: state.bwEnabled,
      },
    }, [bitmap]);
    flashStatus('Processing…');
    logEvent('capture-start');
  }

  function handleProcessedCapture(data) {
    const { imageBitmap, width, height, meta } = data;
    els.result.width = width;
    els.result.height = height;
    resultCtx.drawImage(imageBitmap, 0, 0, width, height);
    if (imageBitmap.close) imageBitmap.close();
    els.btnDownload.disabled = true;
    setTimeout(() => { els.btnDownload.disabled = false; }, DOWNLOAD_RETRY_DELAY);
    flashStatus(meta?.mode === 'bw' ? 'Captured (B&W) ✓' : 'Captured ✓');
    logEvent('capture-success', meta);
    state.captureInProgress = false;
    setButtons(Boolean(state.stream));
  }

  async function downloadResult() {
    const fmt = els.fmt.value;
    const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
    const quality = fmt === 'png' ? 1 : 0.92;
    try {
      const blob = await new Promise((resolve, reject) => {
        els.result.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error('Canvas produced an empty blob'));
        }, mime, quality);
      });
      const filename = `receipt_${Date.now()}.${fmt === 'png' ? 'png' : 'jpg'}`;
      saveBlob(blob, filename);
      flashStatus('Download ready ✓');
      logEvent('download', { format: fmt, size: blob.size });
    } catch (err) {
      console.error('download failed', err);
      flashStatus('Download failed — retry');
      logEvent('download-error', err);
    }
  }

  function saveBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function handlePresetChange() {
    state.preset = els.preset.value;
    if (state.preset === 'scanner') {
      state.bwEnabled = true;
      els.toggleBW.checked = true;
    }
    logEvent('preset-change', { preset: state.preset });
  }

  function handleBWToggle() {
    state.bwEnabled = els.toggleBW.checked;
    logEvent('bw-toggle', { enabled: state.bwEnabled });
  }

  function setupDeviceMotion() {
    window.addEventListener('devicemotion', (event) => {
      const acc = event.accelerationIncludingGravity;
      if (!acc) return;
      const magnitude = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
      state.deviceMotion = { magnitude, lastUpdate: performance.now() };
    }, { passive: true });
  }

  function initUI() {
    els.btnStart.addEventListener('click', async () => {
      try {
        await startCamera();
        setButtons(true);
        els.status.textContent = 'Camera: on';
      } catch (err) {
        console.error(err);
        els.status.textContent = 'Camera: failed';
        logEvent('camera-start-error', err);
      }
    });
    els.btnStop.addEventListener('click', () => {
      stopCamera();
      setButtons(false);
      els.status.textContent = 'Camera: off';
      destroyWorkers();
    });
    els.btnTorch.addEventListener('click', toggleTorch);
    els.btnScan.addEventListener('click', captureAndCrop);
    els.btnDownload.addEventListener('click', downloadResult);
    els.btnAdjust.addEventListener('click', () => {
      enableManualAdjust();
      setButtons(Boolean(state.stream));
    });
    els.btnResetAdjust.addEventListener('click', () => {
      resetManualAdjust();
      setButtons(Boolean(state.stream));
    });
    els.preset.addEventListener('change', handlePresetChange);
    els.toggleBW.addEventListener('change', handleBWToggle);

    els.overlay.addEventListener('pointerdown', handleOverlayPointerDown);
    els.overlay.addEventListener('pointermove', handleOverlayPointerMove);
    els.overlay.addEventListener('pointerup', handleOverlayPointerUp);
    els.overlay.addEventListener('pointercancel', handleOverlayPointerUp);
  }

  async function init() {
    setupDeviceMotion();
    const fixture = await loadFixtureFromQuery();
    if (fixture) {
      handleDetectionLoop();
      return;
    }
    try {
      await loadOpenCV(() => {
        els.status.textContent = 'opencv: ready';
      });
      ensureDetectorWorker();
      ensureProcessorWorker();
      setButtons(false);
      handleDetectionLoop();
    } catch (err) {
      console.error(err);
      els.status.textContent = 'opencv: failed to load';
      logEvent('opencv-load-error', err);
    }
  }

  initUI();
  init();

  window.ReceiptScanner = {
    start: () => els.btnStart.click(),
    stop: () => els.btnStop.click(),
    capture: () => els.btnScan.click(),
    torch: toggleTorch,
    download: () => { downloadResult(); },
  };
})();
