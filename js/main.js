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
  btnEdit: document.getElementById('btnEdit'),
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

let editMode = false;
let editQuad = null;
let lastVideoQuad = null;
let dragIdx = -1;

const SMOOTH_ALPHA = 0.12;
let lockActive = false, lockFrames = 0;
const LOCK_HYST = 18;
let MAX_STEP_PX = 6;

function syncOverlaySize(){
  if(!els.overlay) return;
  const { clientWidth: w, clientHeight: h } = els.overlay;
  if(els.overlay.width !== w) els.overlay.width = w;
  if(els.overlay.height !== h) els.overlay.height = h;
}
window.addEventListener('resize', syncOverlaySize);
syncOverlaySize();

// detection canvas (reused)
const detCanvas = document.createElement('canvas');
const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });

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
  syncOverlaySize();

  stream = s;
  track = s.getVideoTracks()[0];
  els.status.textContent = 'Camera ready';
}

// ------------ Main loop ------------
function loop(){
  if(!detectorRunning) return;
  if(els.cam.readyState < 2){ requestAnimationFrame(loop); return; }
  if(!els.cam.videoWidth || !els.cam.videoHeight){ requestAnimationFrame(loop); return; }
  syncOverlaySize();

  const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
  const maxDim = 1440; // a bit larger to help pale edges
  const scale = Math.min(1, maxDim/Math.max(vw,vh));
  const dw = Math.round(vw*scale), dh = Math.round(vh*scale);
  detScale = { sx: vw/dw, sy: vh/dh };

  detCanvas.width = dw; detCanvas.height = dh;
  detCtx.drawImage(els.cam, 0, 0, dw, dh);
  const src = cv.imread(detCanvas);

  // DEBUG: show mask on overlay corner (comment out in production)
if (window.__debugMasks){
  const { brightMask, darkMask } = DetectorDebug.maskPolarityDebug(src);
  const dbg = document.getElementById('overlay').getContext('2d');
  const img = new ImageData(new Uint8ClampedArray(brightMask.data), brightMask.cols, brightMask.rows);
  // ...draw small thumbnail etc.
}
  
  const quad = findDocumentQuad(src);

  if(quad){
    const cand = isDocCandidate(quad, dw, dh);

    if(!smoothQuad) smoothQuad = quad.map(p=>({x:p.x,y:p.y}));
    else{
      for(let i=0;i<4;i++){
        const target = {
          x: smoothQuad[i].x*(1-SMOOTH_ALPHA) + quad[i].x*SMOOTH_ALPHA,
          y: smoothQuad[i].y*(1-SMOOTH_ALPHA) + quad[i].y*SMOOTH_ALPHA
        };
        smoothQuad[i] = capCornerStep(smoothQuad[i], target, MAX_STEP_PX);
      }
    }

    const videoQuad = smoothQuad?.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy }));
    const overlayQuad = videoQuad ? videoToOverlayPoints(videoQuad, els.cam, els.overlay) : null;

    if(editMode && editQuad){
      drawOverlay(els.overlay, editQuad, 0);
    } else {
      drawOverlay(els.overlay, overlayQuad, stableCount);
    }

    const same = lastQuad ? iouBox(bboxFromQuad(lastQuad), bboxFromQuad(quad)) > 0.85 : false;
    lockFrames = same ? Math.min(lockFrames+1,60) : Math.max(lockFrames-1,0);
    lockActive = lockFrames > LOCK_HYST;
    stableCount = (cand.ok && lockActive) ? Math.min(stableCount+1,60) : 0;
    lastQuad = quad;

    if(els.callout && els.calloutText){
      els.callout.hidden = false;
      els.calloutText.textContent = cand.ok ? 'Hold steady…' : cand.reason;
    }

    if(autoMode && cand.ok && lockActive && stableCount>15){
      const scaled = smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy }));
      captureWithQuad(scaled);
      stableCount = 0;
    }
  } else {
    if(!(editMode && editQuad)){
      drawOverlay(els.overlay, null, 0);
    }
    stableCount = 0; lastQuad = null; smoothQuad = null; lockActive = false; lockFrames = 0;
    if(els.callout) els.callout.hidden = true;
  }

  src.delete();
  requestAnimationFrame(loop);
}

// ------------ Capture / filters / OCR ------------
async function captureWithQuad(videoSpaceQuadOverride){
  if(videoSpaceQuadOverride){
    lastVideoQuad = videoSpaceQuadOverride.map(p=>({ ...p }));
  }
  const quad = (videoSpaceQuadOverride !== undefined) ? videoSpaceQuadOverride : lastVideoQuad;

  editMode = false;
  editQuad = null;
  dragIdx = -1;
  if(els.btnApply) els.btnApply.hidden = true;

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
    const detQuad = smoothQuad || lastQuad;
    const videoQuad = detQuad ? detQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })) : null;
    lastVideoQuad = videoQuad ? videoQuad.map(p=>({ ...p })) : null;
    captureWithQuad();
  });
  els.btnRetake.addEventListener('click', ()=>{
    els.sheet.hidden = true;
    if(els.backdrop) els.backdrop.hidden = true;
    editMode = false;
    editQuad = null;
    dragIdx = -1;
    if(els.btnApply) els.btnApply.hidden = true;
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

  els.btnEdit?.addEventListener('click', ()=>{
    if(!lastVideoQuad) return;
    syncOverlaySize();
    editQuad = videoToOverlayPoints(lastVideoQuad, els.cam, els.overlay);
    if(!editQuad) return;
    editMode = true;
    if(els.btnApply) els.btnApply.hidden = false;
    drawOverlay(els.overlay, editQuad, 0);
  });

  els.btnApply?.addEventListener('click', async ()=>{
    if(!editMode || !editQuad) return;
    syncOverlaySize();
    const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
    if(!vw || !vh) return;
    const ow = els.overlay.clientWidth, oh = els.overlay.clientHeight;
    const va = vw/vh, oa = ow/oh;
    let drawW, drawH, offX, offY;
    if (va > oa) { drawW = ow; drawH = ow/va; offX = 0; offY = (oh - drawH)/2; }
    else { drawH = oh; drawW = oh*va; offY = 0; offX = (ow - drawW)/2; }
    const sx = drawW / vw, sy = drawH / vh;

    const editedVideoQuad = editQuad.map(p => ({
      x: (p.x - offX) / sx,
      y: (p.y - offY) / sy
    }));

    await captureWithQuad(editedVideoQuad);
    editMode = false;
    editQuad = null;
    if(els.btnApply) els.btnApply.hidden = true;
  });

  els.overlay.addEventListener('pointerdown', (e)=>{
    if(!editMode || !editQuad) return;
    const r = els.overlay.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    dragIdx = editQuad.findIndex(p => Math.hypot(p.x - x, p.y - y) < 16);
    if(dragIdx >= 0){
      els.overlay.setPointerCapture?.(e.pointerId);
    }
  });

  els.overlay.addEventListener('pointermove', (e)=>{
    if(!editMode || dragIdx < 0) return;
    const r = els.overlay.getBoundingClientRect();
    editQuad[dragIdx] = { x: e.clientX - r.left, y: e.clientY - r.top };
    drawOverlay(els.overlay, editQuad, 0);
  });

  const releaseDrag = (e)=>{
    if(dragIdx < 0) return;
    if(els.overlay.hasPointerCapture?.(e.pointerId)){
      els.overlay.releasePointerCapture(e.pointerId);
    }
    dragIdx = -1;
  };

  els.overlay.addEventListener('pointerup', releaseDrag);
  els.overlay.addEventListener('pointercancel', releaseDrag);

  // Keep overlay aligned on resize/orientation change
  const ro = window.ResizeObserver ? new ResizeObserver(()=>{
    syncOverlaySize();
    const videoQuad = smoothQuad?.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy }));
    const overlayQuad = videoQuad ? videoToOverlayPoints(videoQuad, els.cam, els.overlay) : null;
    if(editMode && editQuad){
      drawOverlay(els.overlay, editQuad, 0);
    } else {
      drawOverlay(els.overlay, overlayQuad, stableCount);
    }
  }) : null;
  ro?.observe(document.querySelector('.cam-wrap') || document.body);
}

function boot(){
  // Show loader state
  setLibStatus('Loading OpenCV…');

  // Poll for OpenCV readiness
  const cvReady = new Promise(res=>{
    if(window.cv && cv.getBuildInformation) return res();
    const t = setInterval(()=>{
      if(window.cv && cv.getBuildInformation){
        clearInterval(t); res();
      }
    }, 50);
  });

  // Start camera immediately; update loader status when camera is ready
  const camReady = initCamera()
    .then(()=> setLibStatus('Camera ready — finishing OpenCV…'))
    .catch(()=> setLibStatus('Camera access failed'));

  Promise.all([cvReady, camReady]).then(async ()=>{
    setLibStatus('Initializing…');

    const startLoop = ()=>{
      if(detectorRunning) return;
      detectorRunning = true;
      syncOverlaySize();
      requestAnimationFrame(loop);
    };

    if(els.cam.readyState >= 2 && els.cam.videoWidth && els.cam.videoHeight){
      startLoop();
    } else {
      const once = ()=>{ startLoop(); };
      els.cam.addEventListener('loadedmetadata', once, { once:true });
      els.cam.addEventListener('canplay', once, { once:true });
    }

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
}

document.addEventListener('DOMContentLoaded', boot);
