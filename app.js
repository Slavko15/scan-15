import {
  orderQuad,
  quadSane,
} from './geometry.js';
import { RECEIPT_FIXTURES, buildFixtureQuad } from './receipt-fixtures.js';

(() => {
  const testHarness = (() => {
    if (typeof window === 'undefined') return null;
    const existing = window.__scannerTestHook;
    const harness = existing && typeof existing === 'object' ? existing : {};
    harness.events = Array.isArray(harness.events) ? harness.events : [];
    harness.snapshot = harness.snapshot || null;
    if (typeof harness.clearEvents !== 'function') {
      harness.clearEvents = () => { harness.events.length = 0; };
    }
    if (typeof harness.getEvents !== 'function') {
      harness.getEvents = () => harness.events.map((entry) => ({ ...entry }));
    }
    window.__scannerTestHook = harness;
    return harness;
  })();

  function cloneForTest(value) {
    if (typeof value === 'undefined') return undefined;
    if (typeof structuredClone === 'function') {
      try { return structuredClone(value); } catch (err) { /* ignore */ }
    }
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (err) {
      return value;
    }
  }

  function pushTestEvent(event, detail) {
    if (!testHarness) return;
    const entry = {
      event,
      detail: detail === undefined ? undefined : cloneForTest(detail),
      timestamp: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
    };
    testHarness.events.push(entry);
    if (testHarness.events.length > 250) {
      testHarness.events.splice(0, testHarness.events.length - 250);
    }
    if (typeof testHarness.onEvent === 'function') {
      try {
        testHarness.onEvent(entry);
      } catch (err) {
        console.warn('test harness listener failed', err);
      }
    }
  }
  const OPENCV_BASES = [
    { base: '/opencv-simd/', script: 'opencv-simd-mt.js', label: 'simd+threads' },
    { base: '/opencv-simd/', script: 'opencv-simd.js', label: 'simd' },
    { base: 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.9.0/build/', script: 'opencv.js', label: 'cdn' },
    { base: 'https://unpkg.com/@techstark/opencv-js@4.9.0/dist/', script: 'opencv.js', label: 'unpkg' },
    { base: 'https://docs.opencv.org/4.x/', script: 'opencv.js', label: 'baseline' },
  ];

  function shouldSkipVariant(base) {
    // Never skip CDN variants (they start with http/https)
    if (!base || base[0] !== '/') return false;
    
    if (typeof window === 'undefined') return true;
    
    // Always try cross-origin isolated environments
    if (window.crossOriginIsolated) return false;
    
    // For local paths, be more permissive in trying them
    try {
      const { hostname } = window.location || {};
      // If we can't determine location, try the variant anyway (more permissive)
      if (!hostname) return false;
      
      const isLocalDev = hostname === 'localhost'
        || hostname === '127.0.0.1'
        || hostname.startsWith('192.168.')
        || hostname.startsWith('10.')
        || hostname.endsWith('.local');
      
      // Skip local paths only in clearly remote environments
      if (isLocalDev) return false; // Always try in local dev
      
      // For remote environments, skip local paths (they won't exist)
      return true;
    } catch (err) {
      console.warn('failed to evaluate window location', err);
      // On error, try the variant (more permissive)
      return false;
    }
  }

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
  const DEBUG_DETECTION_TOASTS = true;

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
    toastHost: document.getElementById('toastHost'),
  };
  const viewCtx = els.view.getContext('2d');
  const overlayCtx = els.overlay.getContext('2d');
  const resultCtx = els.result.getContext('2d');

  const toastState = {
    lastShown: new Map(),
  };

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
    lastDetectionSummary: null,
    lastDetectionSummaryAt: 0,
  };

  function showToast(message, options = {}) {
    const {
      id = null,
      duration = 3600,
      variant = 'info',
      throttleMs = 0,
      once = false,
    } = options;
    const host = els.toastHost;
    if (!host) return;
    const now = Date.now();
    if (id) {
      const prev = toastState.lastShown.get(id);
      if (prev) {
        if (prev.once) return;
        if (throttleMs > 0 && now - prev.time < throttleMs) return;
      }
      toastState.lastShown.set(id, { time: now, once });
    }
    const toast = document.createElement('div');
    toast.className = 'scan-toast';
    if (variant && variant !== 'info') {
      toast.classList.add(`scan-toast--${variant}`);
    }
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    host.appendChild(toast);
    requestAnimationFrame(() => {
      toast.classList.add('scan-toast--visible');
    });
    setTimeout(() => {
      toast.classList.remove('scan-toast--visible');
      setTimeout(() => {
        toast.remove();
      }, 220);
    }, duration);
  }

  function debugDetectionStep(step, message, options = {}) {
    if (!DEBUG_DETECTION_TOASTS) return;
    const {
      id = null,
      throttleMs = 2000,
      duration = 3600,
      variant = 'info',
      once = false,
    } = options;
    showToast(`Detection: ${message}`, {
      id: id || `detection-${step}`,
      throttleMs,
      duration,
      variant,
      once,
    });
  }

  function updateTestSnapshot() {
    if (!testHarness) return;
    const cloneQuad = (quad) => (quad ? quad.map((p) => ({ x: p.x, y: p.y })) : null);
    testHarness.snapshot = {
      fixture: state.fixture?.name ?? null,
      hasSIMD: state.hasSIMD,
      detectionConfidence: state.detectionConfidence,
      bestQuad: cloneQuad(state.bestQuad),
      autoQuad: cloneQuad(state.autoQuad),
      manualQuad: cloneQuad(state.manualQuad),
      detectionSize: { ...state.detectionSize },
      fixtureSize: state.fixture ? { width: state.fixture.width, height: state.fixture.height } : null,
      overlaySize: { width: els.overlay.width, height: els.overlay.height },
      binarySize: { width: els.binary.width, height: els.binary.height },
      resultSize: { width: els.result.width, height: els.result.height },
      buttons: {
        startDisabled: els.btnStart.disabled,
        scanDisabled: els.btnScan.disabled,
        downloadDisabled: els.btnDownload.disabled,
      },
      statusText: els.status.textContent,
    };
  }

  if (testHarness) {
    testHarness.getSnapshot = () => (testHarness.snapshot ? cloneForTest(testHarness.snapshot) : null);
    testHarness.getEvents = () => testHarness.events.map((entry) => ({ ...entry, detail: cloneForTest(entry.detail) }));
    testHarness.clearEvents = () => { testHarness.events.length = 0; };
  }

  function logEvent(event, detail) {
    if (typeof detail !== 'undefined') {
      console.info(`${TELEMETRY_PREFIX} ${event}`, detail);
    } else {
      console.info(`${TELEMETRY_PREFIX} ${event}`);
    }
    pushTestEvent(event, detail);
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
    updateTestSnapshot();
  }

  function flashStatus(text) {
    els.status.textContent = text;
    if (state.statusTimer) clearTimeout(state.statusTimer);
    state.statusTimer = setTimeout(() => {
      els.status.textContent = 'Ready';
      updateTestSnapshot();
    }, STATUS_RESET_MS);
    updateTestSnapshot();
  }

  async function loadOpenCV(onReady) {
    const errors = [];
    
    for (let i = 0; i < OPENCV_BASES.length; i++) {
      const variant = OPENCV_BASES[i];
      const variantLabel = `${variant.base}${variant.script}`;
      
      if (shouldSkipVariant(variant.base)) {
        console.log(`[Main] Skipping variant ${i + 1}/${OPENCV_BASES.length}: ${variant.label} (environment check)`);
        continue;
      }
      
      console.log(`[Main] Trying variant ${i + 1}/${OPENCV_BASES.length}: ${variant.label}`);
      
      try {
        await new Promise((resolve, reject) => {
          // Check if OpenCV is already loaded
          if (window.cv && cv.getBuildInformation) {
            console.log('[Main] OpenCV already loaded');
            resolve();
            return;
          }
          
          // Set up Module configuration
          window.Module = {
            locateFile: (path) => `${variant.base}${path}`,
            mainScriptUrlOrBlob: `${variant.base}${variant.script}`,
            onRuntimeInitialized() { 
              console.log(`[Main] OpenCV initialized successfully from ${variant.label}`);
              resolve(); 
            },
          };
          
          const script = document.createElement('script');
          script.src = `${variant.base}${variant.script}`;
          script.async = true;
          
          if (/^https?:\/\//.test(variant.base)) {
            script.crossOrigin = 'anonymous';
          }
          
          script.onerror = (event) => {
            script.remove();
            reject(new Error(`Failed to load ${variant.script}: Script error`));
          };
          
          script.onload = () => {
            console.log(`[Main] Script loaded: ${variant.label}`);
          };
          
          document.head.appendChild(script);
          
          // Add timeout to prevent hanging
          setTimeout(() => {
            if (!window.cv || !cv.getBuildInformation) {
              reject(new Error(`Timeout loading ${variant.script}`));
            }
          }, 15000);
        });
        
        // Success!
        state.hasSIMD = Boolean(variant?.label?.includes('simd'));
        console.log(`[Main] OpenCV loaded successfully: ${variant.label}`);
        logEvent('opencv-ready', { variant: variant.label });
        if (typeof onReady === 'function') onReady();
        return;
      } catch (err) {
        const errorMsg = err?.message || String(err);
        errors.push({ variant: variant.label, error: errorMsg });
        
        // Clean up failed module
        if (typeof window !== 'undefined') {
          delete window.Module;
        }
        
        console.error(`[Main] Variant ${i + 1}/${OPENCV_BASES.length} failed: ${variant.label}`, errorMsg);
        logEvent('opencv-variant-failed', { variant: variant.label, error: errorMsg });
      }
    }
    
    // All variants failed - provide detailed error
    console.error('[Main] All OpenCV variants failed:', errors);
    const errorDetails = errors.map((e, i) => `\n  ${i + 1}. ${e.variant}: ${e.error}`).join('');
    throw new Error(`Unable to load OpenCV.js. Attempted ${errors.length} variant(s):${errorDetails}`);
  }

  function ensureDetectorWorker() {
    if (state.detectorWorker) return;
    state.detectorWorker = new Worker('detector.worker.js', { type: 'module' });
    debugDetectionStep('worker-created', 'worker created', { once: true, throttleMs: 0 });
    state.detectorWorker.addEventListener('message', (event) => {
      const { type, data } = event.data || {};
      if (type === 'ready') {
        state.detectorReady = true;
        logEvent('detector-ready', data);
        debugDetectionStep('worker-ready', `worker ready (${data?.variant?.label || 'unknown'})`, {
          variant: 'success',
          once: true,
          throttleMs: 0,
        });
      } else if (type === 'detection') {
        debugDetectionStep('result-received', 'result received from worker', { throttleMs: 4000 });
        handleDetectionResult(data);
      } else if (type === 'log') {
        logEvent(`detector:${data.event}`, data.detail);
      } else if (type === 'error') {
        console.error('Detector error', data?.error);
        debugDetectionStep('worker-error', data?.error ? `error: ${data.error}` : 'unknown worker error', {
          variant: 'error',
          throttleMs: 0,
        });
        if (data?.recoverable && data?.reason === 'bitmap-processing-unsupported') {
          state.useImageDataForDetection = true;
          logEvent('detector-fallback', { reason: data.reason });
          debugDetectionStep('worker-fallback', 'bitmap unsupported — switching to ImageData', {
            variant: 'warning',
            once: true,
            throttleMs: 0,
          });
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
    pushTestEvent('detection-result', {
      confidence: state.detectionConfidence,
      bestQuad: state.bestQuad ? state.bestQuad.map((p) => ({ x: p.x, y: p.y })) : null,
      detectionSize: state.detectionSize,
    });
    updateTestSnapshot();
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
    if (!quad || quad.length !== 4) {
      updateTestSnapshot();
      return;
    }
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
    updateTestSnapshot();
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
      debugDetectionStep('capture-read-error', 'failed to read pixels for detection', {
        variant: 'error',
        throttleMs: 4000,
      });
      return null;
    }
  }

  function computeFallbackTargetSize(quad, options) {
    const widthTop = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
    const widthBot = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
    const heightL = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
    const heightR = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
    if (options.receiptMode) {
      const estW = Math.max(widthTop, widthBot);
      const estH = Math.max(heightL, heightR);
      const aspect = Math.max(1, estH / Math.max(estW, 1));
      return {
        targetW: options.outputWidth,
        targetH: Math.min(Math.round(options.outputWidth * aspect), options.maxOutputHeight),
      };
    }
    const baseW = Math.max(widthTop, widthBot);
    const baseH = Math.max(heightL, heightR);
    let long = Math.max(baseW, baseH) * options.autoScale;
    if (long > options.maxLongSide) long = options.maxLongSide;
    const aspect = baseW / Math.max(baseH, 1e-3);
    if (aspect >= 1) {
      return { targetW: Math.round(long), targetH: Math.round(long / Math.max(aspect, 1e-3)) };
    }
    return { targetH: Math.round(long), targetW: Math.round(long * aspect) };
  }

  function computeOtsuThreshold(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i += 1) sum += i * hist[i];
    let sumB = 0;
    let wB = 0;
    let maxBetween = -1;
    let threshold = 128;
    for (let t = 0; t < 256; t += 1) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > maxBetween) {
        maxBetween = between;
        threshold = t;
      }
    }
    return threshold;
  }

  function enhanceColorImage(imageData) {
    const { data } = imageData;
    let minR = 255; let minG = 255; let minB = 255;
    let maxR = 0; let maxG = 0; let maxB = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r < minR) minR = r;
      if (g < minG) minG = g;
      if (b < minB) minB = b;
      if (r > maxR) maxR = r;
      if (g > maxG) maxG = g;
      if (b > maxB) maxB = b;
    }
    const scaleR = maxR > minR ? 255 / (maxR - minR) : 1;
    const scaleG = maxG > minG ? 255 / (maxG - minG) : 1;
    const scaleB = maxB > minB ? 255 / (maxB - minB) : 1;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = Math.max(0, Math.min(255, (data[i] - minR) * scaleR));
      data[i + 1] = Math.max(0, Math.min(255, (data[i + 1] - minG) * scaleG));
      data[i + 2] = Math.max(0, Math.min(255, (data[i + 2] - minB) * scaleB));
      data[i + 3] = 255;
    }
    return imageData;
  }

  function applyMonochrome(imageData) {
    const { data, width, height } = imageData;
    const hist = new Array(256).fill(0);
    const grayscale = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      const value = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
      grayscale[p] = value;
      hist[value] += 1;
    }
    let threshold = computeOtsuThreshold(hist, width * height);
    threshold = Math.max(60, Math.min(220, threshold));
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      const value = grayscale[p] < threshold ? 0 : 255;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
      data[i + 3] = 255;
    }
    return imageData;
  }

  function solveLinearSystem(matrix, vector) {
    const n = vector.length;
    for (let i = 0; i < n; i += 1) {
      let pivot = i;
      for (let j = i + 1; j < n; j += 1) {
        if (Math.abs(matrix[j][i]) > Math.abs(matrix[pivot][i])) pivot = j;
      }
      if (Math.abs(matrix[pivot][i]) < 1e-12) continue;
      if (pivot !== i) {
        const tmpRow = matrix[i];
        matrix[i] = matrix[pivot];
        matrix[pivot] = tmpRow;
        const tmpVal = vector[i];
        vector[i] = vector[pivot];
        vector[pivot] = tmpVal;
      }
      const pivotVal = matrix[i][i];
      for (let k = i; k < n; k += 1) matrix[i][k] /= pivotVal;
      vector[i] /= pivotVal;
      for (let j = 0; j < n; j += 1) {
        if (j === i) continue;
        const factor = matrix[j][i];
        if (Math.abs(factor) < 1e-12) continue;
        for (let k = i; k < n; k += 1) {
          matrix[j][k] -= factor * matrix[i][k];
        }
        vector[j] -= factor * vector[i];
      }
    }
    return vector;
  }

  function computeHomography(src, dst) {
    const matrix = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const vector = new Array(8).fill(0);
    for (let i = 0; i < 4; i += 1) {
      const sx = src[i].x;
      const sy = src[i].y;
      const dx = dst[i].x;
      const dy = dst[i].y;
      const row = i * 2;
      matrix[row][0] = sx;
      matrix[row][1] = sy;
      matrix[row][2] = 1;
      matrix[row][6] = -dx * sx;
      matrix[row][7] = -dx * sy;
      vector[row] = dx;
      const row2 = row + 1;
      matrix[row2][3] = sx;
      matrix[row2][4] = sy;
      matrix[row2][5] = 1;
      matrix[row2][6] = -dy * sx;
      matrix[row2][7] = -dy * sy;
      vector[row2] = dy;
    }
    const solution = solveLinearSystem(matrix, vector);
    return [
      solution[0], solution[1], solution[2],
      solution[3], solution[4], solution[5],
      solution[6], solution[7], 1,
    ];
  }

  function warpPerspective(imageData, quad, targetW, targetH) {
    const rect = [
      { x: 0, y: 0 },
      { x: targetW - 1, y: 0 },
      { x: targetW - 1, y: targetH - 1 },
      { x: 0, y: targetH - 1 },
    ];
    const H = computeHomography(rect, quad);
    const { data: src, width: srcW, height: srcH } = imageData;
    const dst = new Uint8ClampedArray(targetW * targetH * 4);
    for (let y = 0; y < targetH; y += 1) {
      for (let x = 0; x < targetW; x += 1) {
        const denom = H[6] * x + H[7] * y + H[8];
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;
        const dstIndex = (y * targetW + x) * 4;
        if (sx < 0 || sy < 0 || sx >= srcW - 1 || sy >= srcH - 1) {
          dst[dstIndex] = 255;
          dst[dstIndex + 1] = 255;
          dst[dstIndex + 2] = 255;
          dst[dstIndex + 3] = 255;
          continue;
        }
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const tx = sx - x0;
        const ty = sy - y0;
        const x1 = Math.min(x0 + 1, srcW - 1);
        const y1 = Math.min(y0 + 1, srcH - 1);
        const idx00 = (y0 * srcW + x0) * 4;
        const idx10 = (y0 * srcW + x1) * 4;
        const idx01 = (y1 * srcW + x0) * 4;
        const idx11 = (y1 * srcW + x1) * 4;
        for (let c = 0; c < 3; c += 1) {
          const v00 = src[idx00 + c];
          const v10 = src[idx10 + c];
          const v01 = src[idx01 + c];
          const v11 = src[idx11 + c];
          const top = v00 * (1 - tx) + v10 * tx;
          const bottom = v01 * (1 - tx) + v11 * tx;
          dst[dstIndex + c] = Math.max(0, Math.min(255, top * (1 - ty) + bottom * ty));
        }
        dst[dstIndex + 3] = 255;
      }
    }
    return new ImageData(dst, targetW, targetH);
  }

  async function processFixtureCapture(bitmap, quad, options) {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = bitmap.width;
    sourceCanvas.height = bitmap.height;
    const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    sourceCtx.drawImage(bitmap, 0, 0);
    const sourceData = sourceCtx.getImageData(0, 0, bitmap.width, bitmap.height);

    const { targetW, targetH } = computeFallbackTargetSize(quad, options);
    const warped = warpPerspective(sourceData, quad, Math.max(1, targetW), Math.max(1, targetH));
    const processed = options.blackWhite ? applyMonochrome(warped) : enhanceColorImage(warped);

    const pad = options.padding ?? 0;
    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = processed.width + pad * 2;
    finalCanvas.height = processed.height + pad * 2;
    const finalCtx = finalCanvas.getContext('2d');
    finalCtx.fillStyle = '#fff';
    finalCtx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);
    const processedCanvas = document.createElement('canvas');
    processedCanvas.width = processed.width;
    processedCanvas.height = processed.height;
    processedCanvas.getContext('2d').putImageData(processed, 0, 0);
    finalCtx.drawImage(processedCanvas, pad, pad);

    const imageBitmap = await createImageBitmap(finalCanvas);
    return {
      imageBitmap,
      width: finalCanvas.width,
      height: finalCanvas.height,
      meta: {
        width: finalCanvas.width,
        height: finalCanvas.height,
        mode: options.blackWhite ? 'bw' : 'color',
        preset: options.preset,
      },
    };
  }

  async function loadFixtureFromQuery() {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const fixtureName = params.get('fixture');
    if (!fixtureName) return null;
    const fixtureConfig = RECEIPT_FIXTURES[fixtureName] || { src: `tests/${fixtureName}` };
    const hasReferenceQuad = Boolean(fixtureConfig.normalizedQuad);
    if (!hasReferenceQuad) {
      ensureDetectorWorker();
      ensureProcessorWorker();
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

    const quad = fixtureConfig.normalizedQuad
      ? buildFixtureQuad(fixtureName, image.naturalWidth, image.naturalHeight)
      : null;

    state.fixture = {
      name: fixtureName,
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      quad,
      fallback: hasReferenceQuad,
    };
    state.lastDetectionSummary = null;
    state.lastDetectionSummaryAt = 0;
    els.video.style.display = 'none';
    updateOverlaySize(state.fixture.width, state.fixture.height);
    els.binary.width = state.fixture.width;
    els.binary.height = state.fixture.height;
    els.result.width = state.fixture.width;
    els.result.height = state.fixture.height;
    ensureCaptureCanvas(state.fixture.width, state.fixture.height);
    state.detectionSize = { width: state.fixture.width, height: state.fixture.height };
    if (quad) {
      state.bestQuad = quad.map((p) => ({ ...p }));
      state.autoQuad = state.bestQuad.map((p) => ({ ...p }));
      state.detectionConfidence = 1;
    } else {
      state.bestQuad = null;
      state.autoQuad = null;
      state.detectionConfidence = 0;
    }
    drawDetectionOverlay(state.bestQuad);
    setButtons(true);
    els.status.textContent = `Fixture: ${fixtureName}`;
    flashStatus('Fixture ready — adjust or capture');
    if (hasReferenceQuad) {
      state.detectorReady = true;
      logEvent('detector-ready', { variant: 'fixture-reference' });
    }
    logEvent('fixture-loaded', { name: fixtureName, hasReferenceQuad: Boolean(quad) });
    updateTestSnapshot();

    if (state.detectorWorker) {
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
          canvasSize: { width: state.fixture.width, height: state.fixture.height },
        },
      });
      try {
        const bitmap = await createImageBitmap(image);
        state.detectionPending = true;
        state.detectorWorker.postMessage({
          type: 'frame',
          bitmap,
          width: state.fixture.width,
          height: state.fixture.height,
          config: {
            downscale: DOWNSCALE,
            receiptMode: RECEIPT_MODE,
            hasSIMD: state.hasSIMD,
            manualOverride: state.manualEnabled,
          },
          mediaTime: 0,
        }, [bitmap]);
      } catch (err) {
        console.error('Failed to run fixture detection', err);
        logEvent('fixture-detection-error', { error: err?.message || String(err) });
        state.detectionPending = false;
      }
    }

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
    debugDetectionStep('capture-start', 'capturing frame for detection', { throttleMs: 4000 });

    const postImageData = () => {
      const frameData = captureFrameImageData();
      if (!frameData) {
        state.detectionPending = false;
        debugDetectionStep('capture-no-frame', 'no frame data captured', {
          variant: 'error',
          throttleMs: 4000,
        });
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
        debugDetectionStep('frame-posted-imagedata', 'ImageData sent to detector worker', {
          throttleMs: 4000,
        });
      } catch (err) {
        console.error('Failed to post ImageData for detection', err);
        state.detectionPending = false;
        debugDetectionStep('frame-post-error', 'failed to send ImageData to detector', {
          variant: 'error',
          throttleMs: 0,
        });
      }
    };

    if (state.useImageDataForDetection) {
      debugDetectionStep('imagedata-path', 'using ImageData for detection', {
        throttleMs: 0,
        once: true,
      });
      postImageData();
      return;
    }

    createImageBitmap(els.video).then((bitmap) => {
      debugDetectionStep('bitmap-created', 'ImageBitmap captured from video', {
        throttleMs: 6000,
      });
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
      debugDetectionStep('frame-posted-bitmap', 'ImageBitmap sent to detector worker', {
        throttleMs: 4000,
      });
    }).catch((err) => {
      console.error('Failed to create ImageBitmap for detection', err);
      state.useImageDataForDetection = true;
      debugDetectionStep('bitmap-failed', 'ImageBitmap capture failed — switching to ImageData', {
        variant: 'warning',
        throttleMs: 0,
      });
      debugDetectionStep('imagedata-path', 'using ImageData for detection', {
        throttleMs: 0,
        once: true,
      });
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
    const hasQuad = Boolean(overlayQuad && overlayQuad.length === 4);
    const confidencePct = Math.round((state.detectionConfidence || 0) * 100);
    const summaryBucket = `${hasQuad ? 'quad' : 'none'}-${Math.round(confidencePct / 5) * 5}`;
    const now = Date.now();
    if (DEBUG_DETECTION_TOASTS && (summaryBucket !== state.lastDetectionSummary || (now - state.lastDetectionSummaryAt) > 8000)) {
      debugDetectionStep('result-summary', hasQuad
        ? `quadrilateral detected (${confidencePct}% confidence)`
        : `no quadrilateral detected (${confidencePct}% confidence)`, {
        id: `detection-summary-${summaryBucket}`,
        throttleMs: 0,
        variant: hasQuad ? 'success' : 'warning',
      });
      state.lastDetectionSummary = summaryBucket;
      state.lastDetectionSummaryAt = now;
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
    state.lastDetectionSummary = null;
    state.lastDetectionSummaryAt = 0;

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
    state.lastDetectionSummary = null;
    state.lastDetectionSummaryAt = 0;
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
    const options = {
      receiptMode: RECEIPT_MODE,
      outputWidth: OUTPUT_WIDTH,
      maxOutputHeight: MAX_OUTPUT_HEIGHT,
      padding: PAD,
      useA4: state.preset === 'photo' ? false : false,
      autoScale: AUTO_SCALE,
      maxLongSide: MAX_LONG_SIDE,
      preset: state.preset,
      blackWhite: state.bwEnabled,
    };
    flashStatus('Processing…');
    logEvent('capture-start');

    if (state.fixture?.fallback && state.fixture.quad) {
      try {
        const result = await processFixtureCapture(bitmap, quad, options);
        if (bitmap.close) bitmap.close();
        handleProcessedCapture(result);
      } catch (err) {
        console.error('Fixture processing failed', err);
        if (bitmap.close) bitmap.close();
        flashStatus('Processing failed — try again');
        state.captureInProgress = false;
        setButtons(Boolean(state.stream));
      }
      return;
    }

    ensureProcessorWorker();
    state.processorWorker.postMessage({
      type: 'process',
      bitmap,
      quad,
      previewSize: { width: els.view.width, height: els.view.height },
      options,
    }, [bitmap]);
  }

  function handleProcessedCapture(data) {
    const { imageBitmap, width, height, meta } = data;
    els.result.width = width;
    els.result.height = height;
    resultCtx.drawImage(imageBitmap, 0, 0, width, height);
    if (imageBitmap.close) imageBitmap.close();
    els.btnDownload.disabled = true;
    setTimeout(() => {
      els.btnDownload.disabled = false;
      updateTestSnapshot();
    }, DOWNLOAD_RETRY_DELAY);
    flashStatus(meta?.mode === 'bw' ? 'Captured (B&W) ✓' : 'Captured ✓');
    logEvent('capture-success', meta);
    state.captureInProgress = false;
    setButtons(Boolean(state.stream));
    updateTestSnapshot();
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
      updateTestSnapshot();
    } catch (err) {
      console.error('download failed', err);
      flashStatus('Download failed — retry');
      logEvent('download-error', err);
      updateTestSnapshot();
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
    updateTestSnapshot();
  }

  async function init() {
    setupDeviceMotion();
    const fixturePromise = loadFixtureFromQuery();
    try {
      await loadOpenCV(() => {
        if (!state.fixture) {
          els.status.textContent = 'opencv: ready';
        }
        updateTestSnapshot();
      });
    } catch (err) {
      console.error(err);
      els.status.textContent = 'opencv: fallback mode';
      logEvent('opencv-load-error', err);
      logEvent('opencv-ready', { variant: 'fallback' });
      updateTestSnapshot();
    }
    const fixture = await fixturePromise;
    if (!fixture) {
      setButtons(false);
    }
    handleDetectionLoop();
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
