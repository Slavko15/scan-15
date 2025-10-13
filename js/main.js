// main.js (ES module) — Camera + UI + loop + capture + OCR + OpenCV loader

import {
  drawOverlay,
  videoToOverlayPoints,
  bboxFromQuad,
  iouBox,
  capCornerStep,
} from './utils.js';

import {
  findDocumentQuad,
  isDocCandidate,
  enhanceAuto,
  removeShadow,
  superRes2x,
} from './detector.js';

// ------- Elements -------
const els = {
  cam: document.getElementById('cam'),
  overlay: document.getElementById('overlay'),
  status: document.getElementById('status'),

  btnCapture: document.getElementById('btnCapture'),
  btnTorch: document.getElementById('btnTorch'),
  btnAuto: document.getElementById('btnAuto'),
  btnOcr: document.getElementById('btnOcr'),

  sheet: document.getElementById('sheet'),
  preview: document.getElementById('preview'),
  btnRetake: document.getElementById('btnRetake'),
  btnSave: document.getElementById('btnSave'),
  btnAdjust: document.getElementById('btnAdjust'),
  btnApply: document.getElementById('btnApply'),

  flash: document.getElementById('flash'),
  backdrop: document.getElementById('backdrop'),
  callout: document.getElementById('callout'),
  calloutText: document.getElementById('calloutText'),

  fOriginal: document.getElementById('fOriginal'),
  fGray: document.getElementById('fGray'),
  fBinarize: document.getElementById('fBinarize'),
  optEnhance: document.getElementById('optEnhance'),
  optShadow: document.getElementById('optShadow'),
  optHiRes: document.getElementById('optHiRes'),
  optSR: document.getElementById('optSR'),

  ocrText: document.getElementById('ocrText'),
};

// Loader overlay elements
const elsLib = {
  loader: document.getElementById('libLoader'),
  status: document.getElementById('libStatus'),
  hint:   document.getElementById('libHint'),
};
function setLibStatus(msg){ if(elsLib?.status) elsLib.status.textContent = msg; }
function hideLib(){ if(elsLib?.loader) elsLib.loader.style.display = 'none'; }

// ------- State -------
let stream = null, track = null, detectorRunning = false;
let lastQuad = null, smoothQuad = null, stableCount = 0, autoMode = false;
let detScale = { sx: 1, sy: 1 }, croppedCanvas = null;

const SMOOTH_ALPHA = 0.18;
let lockActive = false, lockFrames = 0;
const LOCK_HYST = 18;
let MAX_STEP_PX = 8; // adapted dynamically once video metadata is known
const STABLE_FRAMES = 15;

// detection canvas (reused)
const detCanvas = document.createElement('canvas');
const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });

function renderDebugMaskOverlay(){
  if(!window.__debugMasks) return;
  const dbgCanvas = window.__debugMaskCanvas;
  if(!dbgCanvas) return;
  const ctx = els.overlay.getContext('2d');
  const pad = 12;
  const maxWidth = Math.max(80, Math.min(dbgCanvas.width, els.overlay.width * 0.22));
  const scale = maxWidth / Math.max(1, dbgCanvas.width);
  const drawW = maxWidth;
  const drawH = Math.round(dbgCanvas.height * scale);
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.drawImage(dbgCanvas, pad, pad, drawW, drawH);
  ctx.restore();
  if(window.__debugMaskLabel){
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.font = '12px/1.2 "Inter", "Segoe UI", sans-serif';
    ctx.fillText(window.__debugMaskLabel, pad + 2, pad + drawH + 14);
    ctx.restore();
  }
}

// filter UI
let filterMode = 'original';
function setFilter(mode){
  filterMode = mode;
  [els.fOriginal, els.fGray, els.fBinarize].forEach(b=>b&&b.classList.remove('primary'));
  ({ original:els.fOriginal, gray:els.fGray, binary:els.fBinarize }[mode])?.classList.add('primary');
  renderPreview();
}

// ------------ Camera ------------
async function initCamera(){
  if(!navigator.mediaDevices?.getUserMedia){
    els.status.textContent = 'Camera API not available';
    throw new Error('getUserMedia missing');
  }
  const insecure = location.protocol!=='https:' && !['localhost','127.0.0.1'].includes(location.hostname);
  if(insecure) els.status.textContent = 'Use HTTPS or localhost for camera';

  const tryStream = async (c)=>{ try{ return await navigator.mediaDevices.getUserMedia(c); }catch{ return null; } };

  let s = await tryStream({ video:{ facingMode:{ideal:'environment'}, width:{ideal:1920}, height:{ideal:1080} }, audio:false });
  if(!s){
    const probe = await tryStream({ video:true, audio:false });
    if(probe){
      probe.getVideoTracks().forEach(t=>t.stop());
      const devs = await navigator.mediaDevices.enumerateDevices();
      const vids = devs.filter(d=>d.kind==='videoinput');
      const rear = vids.find(d=>/back|rear|environment/i.test(d.label)) || vids[vids.length-1];
      if(rear) s = await tryStream({ video:{ deviceId:{ exact: rear.deviceId } }, audio:false });
    }
  }
  if(!s) s = await tryStream({ video:true, audio:false });
  if(!s){
    els.status.textContent = 'Failed to access camera';
    throw new Error('camera failed');
  }

  els.cam.srcObject = s;
  els.cam.setAttribute('playsinline','');
  els.cam.setAttribute('autoplay','');
  els.cam.muted = true;
  try{ await els.cam.play(); }catch{}

  stream = s;
  track = s.getVideoTracks()[0];
  els.status.textContent = 'Camera ready';
}

// ------------ Main loop ------------
function loop(){
  if(!detectorRunning) return;
  if(els.cam.readyState < 2){ requestAnimationFrame(loop); return; }

  const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
  const maxDim = 1440; // a bit larger to help pale edges
  const scale = Math.min(1, maxDim/Math.max(vw,vh));
  const dw = Math.max(1, Math.round(vw*scale));
  const dh = Math.max(1, Math.round(vh*scale));
  detScale = { sx: vw/dw, sy: vh/dh };
  MAX_STEP_PX = Math.max(6, Math.min(18, Math.round(Math.max(dw, dh)/160)));

  detCanvas.width = dw; detCanvas.height = dh;
  detCtx.drawImage(els.cam, 0, 0, dw, dh);

  let src = null;
  try{
    src = cv.imread(detCanvas);
    const quad = findDocumentQuad(src);
    const cand = quad ? isDocCandidate(quad, dw, dh) : { ok:false, reason:'Searching…' };
    const isFallbackFrame = quad && quad.__fallback === 'frame';
    const candidateOk = cand.ok && !isFallbackFrame;

    if(!smoothQuad){
      smoothQuad = quad.map(p=>({x:p.x,y:p.y}));
    }else{
      for(let i=0;i<4;i++){
        const target = {
          x: smoothQuad[i].x*(1-SMOOTH_ALPHA) + quad[i].x*SMOOTH_ALPHA,
          y: smoothQuad[i].y*(1-SMOOTH_ALPHA) + quad[i].y*SMOOTH_ALPHA,
        };
        smoothQuad[i] = capCornerStep(smoothQuad[i], target, MAX_STEP_PX);
      }
    }
    smoothQuad.__fallback = quad.__fallback;

    const same = lastQuad ? iouBox(bboxFromQuad(lastQuad), bboxFromQuad(quad)) > 0.88 : false;
    lockFrames = same ? Math.min(lockFrames+1,60) : Math.max(lockFrames-1,0);
    const locked = lockFrames > LOCK_HYST;
    lockActive = candidateOk && locked;
    stableCount = lockActive ? Math.min(stableCount+1,60) : 0;

    const videoQuad = smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy }));
    const overlayQuad = videoToOverlayPoints(videoQuad, els.cam, els.overlay);
    drawOverlay(els.overlay, overlayQuad, stableCount);
    renderDebugMaskOverlay();

    const holdReady = lockActive && stableCount >= STABLE_FRAMES;
    if(els.callout && els.calloutText){
      els.callout.hidden = false;
      let msg;
      if(isFallbackFrame){
        msg = 'Searching for document…';
      }else if(candidateOk){
        msg = holdReady ? 'Hold steady…' : 'Align & fill frame';
      }else{
        msg = cand.reason || 'Align document';
      }
      els.calloutText.textContent = msg;
    }

    if(autoMode && candidateOk && holdReady){
      captureWithQuad(videoQuad);
      stableCount = 0;
    }

    lastQuad = quad.map(p=>({x:p.x,y:p.y}));
    lastQuad.__fallback = quad.__fallback;
  }catch(err){
    console.error('Detector loop error', err);
    drawOverlay(els.overlay, null, 0);
    stableCount = 0; lastQuad = null; smoothQuad = null; lockActive = false; lockFrames = 0;
    if(els.callout) els.callout.hidden = true;
  }finally{
    if(src) src.delete();
    requestAnimationFrame(loop);
  }
}

// ------------ Capture / filters / OCR ------------
async function captureWithQuad(quad){
  if(els.flash){
    els.flash.classList.add('show'); els.flash.hidden = false;
    setTimeout(()=>{ els.flash.classList.remove('show'); els.flash.hidden = true; }, 150);
  }
  if(navigator.vibrate) try{ navigator.vibrate(30); }catch{}

  const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
  const srcCanvas = document.createElement('canvas'); srcCanvas.width = vw; srcCanvas.height = vh;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently:true });
  sctx.drawImage(els.cam, 0, 0, vw, vh);

  if(!quad){
    croppedCanvas = srcCanvas;
  } else {
    const wTop = Math.hypot(quad[1].x-quad[0].x, quad[1].y-quad[0].y);
    const wBot = Math.hypot(quad[2].x-quad[3].x, quad[2].y-quad[3].y);
    const hLeft = Math.hypot(quad[3].x-quad[0].x, quad[3].y-quad[0].y);
    const hRight= Math.hypot(quad[2].x-quad[1].x, quad[2].y-quad[1].y);
    const dstW = Math.round(Math.max(wTop, wBot));
    const dstH = Math.round(Math.max(hLeft, hRight));
    const dstCanvas = document.createElement('canvas'); dstCanvas.width = dstW; dstCanvas.height = dstH;

    const srcMat = cv.imread(srcCanvas), dstMat = new cv.Mat();
    const srcPts = cv.matFromArray(4,1,cv.CV_32FC2,[ quad[0].x,quad[0].y, quad[1].x,quad[1].y, quad[2].x,quad[2].y, quad[3].x,quad[3].y ]);
    const dstPts = cv.matFromArray(4,1,cv.CV_32FC2,[ 0,0, dstW,0, dstW,dstH, 0,dstH ]);
    const M = cv.getPerspectiveTransform(srcPts, dstPts);
    cv.warpPerspective(srcMat, dstMat, M, new cv.Size(dstW, dstH));
    cv.imshow(dstCanvas, dstMat);
    srcMat.delete(); dstMat.delete(); srcPts.delete(); dstPts.delete(); M.delete();
    croppedCanvas = dstCanvas;
  }

  if(els.optHiRes && !els.optHiRes.checked){
    const maxEdge = 1600;
    const s = Math.min(1, maxEdge/Math.max(croppedCanvas.width, croppedCanvas.height));
    if(s < 1){
      const d = document.createElement('canvas');
      d.width = Math.round(croppedCanvas.width*s);
      d.height= Math.round(croppedCanvas.height*s);
      const c = d.getContext('2d');
      c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
      c.drawImage(croppedCanvas, 0, 0, d.width, d.height);
      croppedCanvas = d;
    }
  }
  if(els.optEnhance?.checked){ try{ croppedCanvas = enhanceAuto(croppedCanvas); }catch{} }
  if(els.optShadow?.checked){  try{ croppedCanvas = removeShadow(croppedCanvas); }catch{} }
  if(els.optSR?.checked){      try{ croppedCanvas = await superRes2x(croppedCanvas); }catch{} }

  els.preview.width = croppedCanvas.width;
  els.preview.height= croppedCanvas.height;
  renderPreview();
  els.sheet.hidden = false;
  if(els.backdrop) els.backdrop.hidden = false;
}

function renderPreview(){
  if(!croppedCanvas) return;
  const ctx = els.preview.getContext('2d');
  ctx.clearRect(0,0,els.preview.width,els.preview.height);

  if(filterMode==='original'){
    ctx.drawImage(croppedCanvas,0,0,els.preview.width,els.preview.height);
    return;
  }
  const src = cv.imread(croppedCanvas);
  if(filterMode==='gray'){
    const g=new cv.Mat(); cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
    const r=new cv.Mat(); cv.cvtColor(g,r,cv.COLOR_GRAY2RGBA);
    cv.imshow(els.preview, r);
    src.delete(); g.delete(); r.delete();
  } else if(filterMode==='binary'){
    const g=new cv.Mat(); cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
    const b=new cv.Mat(); cv.adaptiveThreshold(g,b,255,cv.ADAPTIVE_THRESH_GAUSSIAN_C,cv.THRESH_BINARY,21,10);
    const r=new cv.Mat(); cv.cvtColor(b,r,cv.COLOR_GRAY2RGBA);
    cv.imshow(els.preview, r);
    src.delete(); g.delete(); b.delete(); r.delete();
  }
}

// OCR
let tWorker = null;
async function runOcr(){
  if(!croppedCanvas) return;
  try{
    els.status.textContent = tWorker ? 'OCR recognizing…' : 'OCR loading…';
    if(!tWorker){
      tWorker = await Tesseract.createWorker('eng', 1);
      await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' });
    }
    const { data:{ text } } = await tWorker.recognize(croppedCanvas);
    els.ocrText.value = text.trim();
    els.status.textContent = 'OCR done';
  }catch{
    els.status.textContent = 'OCR error';
  }
}

// Torch + Save
async function toggleTorch(){
  try{
    if(!track) return;
    const caps = track.getCapabilities?.();
    if(!caps?.torch){ els.status.textContent = 'Torch not supported'; return; }
    const on = track.getSettings().torch === true;
    await track.applyConstraints({ advanced:[{ torch: !on }] });
    els.status.textContent = 'Torch: ' + (!on ? 'On' : 'Off');
  }catch{
    els.status.textContent = 'Torch toggle failed';
  }
}
function saveJpg(){
  if(!croppedCanvas) return;
  const a = document.createElement('a');
  a.download = 'scan.jpg';
  a.href = croppedCanvas.toDataURL('image/jpeg', 0.9);
  a.click();
  if(els.backdrop) els.backdrop.hidden = true;
}

// ------------ Wire & Boot ------------
function wire(){
  els.btnCapture.addEventListener('click', ()=>{
    const detQ = smoothQuad || lastQuad;
    const q = detQ ? detQ.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })) : null;
    captureWithQuad(q);
  });
  els.btnRetake.addEventListener('click', ()=>{
    els.sheet.hidden = true;
    if(els.backdrop) els.backdrop.hidden = true;
  });
  els.btnSave.addEventListener('click', saveJpg);
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnAuto.addEventListener('click', ()=>{
    autoMode = !autoMode;
    els.btnAuto.classList.toggle('primary', autoMode);
    els.status.textContent = autoMode ? 'Auto-capture: On' : 'Auto-capture: Off';
  });
  els.btnOcr.addEventListener('click', runOcr);

  els.fOriginal?.addEventListener('click', ()=>setFilter('original'));
  els.fGray?.addEventListener('click', ()=>setFilter('gray'));
  els.fBinarize?.addEventListener('click', ()=>setFilter('binary'));

  // Keep overlay aligned on resize/orientation change
  window.addEventListener('resize', ()=>{
    const detQ = smoothQuad || lastQuad;
    const q = detQ ? detQ.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })) : null;
    drawOverlay(els.overlay, q ? videoToOverlayPoints(q, els.cam, els.overlay) : null, stableCount);
    renderDebugMaskOverlay();
  });
}

function boot(){
  // Show loader state
  setLibStatus('Loading OpenCV…');

  // Poll for OpenCV readiness
  const cvReady = new Promise((res)=>{
    if(window.cv && typeof cv.getBuildInformation === 'function') return res();
    const start = performance.now();
    const t = setInterval(()=>{
      if(window.cv && typeof cv.getBuildInformation === 'function'){
        clearInterval(t); res();
        return;
      }
      if(window.__cvReady && window.cv){
        clearInterval(t); res();
        return;
      }
      if(performance.now() - start > 20000){
        clearInterval(t);
        setLibStatus('OpenCV load timeout — continuing…');
        res();
      }
    }, 50);
  });

  // Start camera immediately; update loader status when camera is ready
  const camReady = initCamera()
    .then(()=> setLibStatus('Camera ready — finishing OpenCV…'))
    .catch(()=> setLibStatus('Camera access failed'));

  Promise.all([cvReady, camReady]).then(async ()=>{
    setLibStatus('Initializing…');

    detectorRunning = true;
    requestAnimationFrame(loop);

    try{
      // Warm up OCR silently
      tWorker = await Tesseract.createWorker('eng', 1);
      await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' });
      els.status.textContent = 'Camera & OCR ready';
    }catch{/* ignore */}

    // All set — hide the loader
    hideLib();
  });

  setFilter('original');
  wire();

  els.cam.addEventListener('loadedmetadata', ()=>{
    drawOverlay(els.overlay, null, 0);
    renderDebugMaskOverlay();
  });
}

document.addEventListener('DOMContentLoaded', boot);
