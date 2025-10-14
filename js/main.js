/* main.js — camera, detection loop, and UI bindings for scan-15
   Integrates detector.js and debug toggles.
*/

import { findDocumentQuad, isDocCandidate } from './detector.js';

// ---- Elements ----
const els = {
  video: document.getElementById('video'),
  overlay: document.getElementById('overlay'),
  btnCapture: document.getElementById('btnCapture'),
  result: document.getElementById('result'),
  dbgMask: document.getElementById('toggleMask'),
  dbgQuad: document.getElementById('toggleQuad'),
};

const ctx = els.overlay.getContext('2d', { willReadFrequently: true });

// ---- State ----
let stream = null;
let running = false;
let smoothQuad = null;

// ---- Debug UI helpers ----
function removeIfExists(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}
function setDebugFlag(name, val) {
  window[name] = !!val;
  localStorage.setItem(name, window[name] ? '1' : '0');
  if (!window[name]) {
    if (name === '__showMask') removeIfExists('maskDebug');
    if (name === '__showQuad') removeIfExists('quadDebug');
  }
}
function restoreDebugFlags() {
  const m = localStorage.getItem('__showMask') === '1';
  const q = localStorage.getItem('__showQuad') === '1';
  if (els.dbgMask) els.dbgMask.checked = m;
  if (els.dbgQuad) els.dbgQuad.checked = q;
  setDebugFlag('__showMask', m);
  setDebugFlag('__showQuad', q);
}
function wireDebugToggles() {
  if (els.dbgMask)
    els.dbgMask.addEventListener('change', (e) =>
      setDebugFlag('__showMask', e.target.checked)
    );
  if (els.dbgQuad)
    els.dbgQuad.addEventListener('change', (e) =>
      setDebugFlag('__showQuad', e.target.checked)
    );
}

// ---- Camera initialization ----
async function initCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'environment',
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    els.video.srcObject = stream;
    await els.video.play();
    console.log('📷 Camera started.');
  } catch (err) {
    console.error('Camera error:', err);
    alert('Unable to access camera. Please allow permissions.');
  }
}

// ---- Overlay drawing ----
function drawOverlay(quad) {
  const w = (els.overlay.width = els.overlay.clientWidth);
  const h = (els.overlay.height = els.overlay.clientHeight);
  ctx.clearRect(0, 0, w, h);
  if (!quad) return;
  ctx.strokeStyle = '#00e0b8';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(quad[0].x, quad[0].y);
  for (let i = 1; i < quad.length; i++) ctx.lineTo(quad[i].x, quad[i].y);
  ctx.closePath();
  ctx.stroke();
  for (const p of quad) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#00e0b8';
    ctx.fill();
  }
}

// ---- Perspective crop ----
function cropByQuad(src, quad) {
  const [tl, tr, br, bl] = quad;
  const widthA = Math.hypot(br.x - bl.x, br.y - bl.y);
  const widthB = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const heightA = Math.hypot(tr.x - br.x, tr.y - br.y);
  const heightB = Math.hypot(tl.x - bl.x, tl.y - bl.y);
  const maxW = Math.max(widthA, widthB);
  const maxH = Math.max(heightA, heightB);

  const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0, 0, maxW - 1, 0, maxW - 1, maxH - 1, 0, maxH - 1,
  ]);
  const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, [
    tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y,
  ]);
  const M = cv.getPerspectiveTransform(srcPts, dst);
  const result = new cv.Mat();
  cv.warpPerspective(src, result, M, new cv.Size(maxW, maxH));

  srcPts.delete();
  dst.delete();
  M.delete();
  return result;
}

// ---- Capture button ----
async function capture() {
  const c = document.createElement('canvas');
  c.width = els.video.videoWidth;
  c.height = els.video.videoHeight;
  const ctx2 = c.getContext('2d');
  ctx2.drawImage(els.video, 0, 0, c.width, c.height);

  const src = cv.imread(c);
  const quad = findDocumentQuad(src);
  const cropped = cropByQuad(src, quad);

  cv.imshow(els.result, cropped);

  src.delete();
  cropped.delete();
  console.log('✅ Captured & cropped');
}

// ---- Main detection loop ----
function loop() {
  if (!running || !window.__cvReady) {
    requestAnimationFrame(loop);
    return;
  }

  const v = els.video;
  if (v.readyState < 2) {
    requestAnimationFrame(loop);
    return;
  }

  const tmp = document.createElement('canvas');
  tmp.width = v.videoWidth;
  tmp.height = v.videoHeight;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(v, 0, 0, tmp.width, tmp.height);

  const src = cv.imread(tmp);
  const quad = findDocumentQuad(src);

  // smooth overlay
  if (quad) {
    if (!smoothQuad) smoothQuad = quad;
    else {
      for (let i = 0; i < 4; i++) {
        smoothQuad[i].x = 0.6 * smoothQuad[i].x + 0.4 * quad[i].x;
        smoothQuad[i].y = 0.6 * smoothQuad[i].y + 0.4 * quad[i].y;
      }
    }
    drawOverlay(smoothQuad);
  } else {
    drawOverlay(null);
  }

  src.delete();
  requestAnimationFrame(loop);
}

// ---- Init everything ----
async function boot() {
  wireDebugToggles();
  restoreDebugFlags();

  await initCamera();

  // OpenCV readiness check
  const cvCheck = () => {
    if (window.cv && window.cv.getBuildInformation) {
      console.log('✅ OpenCV ready.');
      window.__cvReady = true;
      running = true;
      loop();
    } else {
      console.log('⏳ Waiting for OpenCV...');
      setTimeout(cvCheck, 500);
    }
  };
  cvCheck();

  els.btnCapture?.addEventListener('click', capture);
}

// ---- Start ----
document.addEventListener('DOMContentLoaded', boot);
