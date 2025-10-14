// main.js (ES module) — Screen-based scanner app with 4 distinct screens

import {
  drawOverlay,
  videoToOverlayPoints,
  bboxFromQuad,
  iouBox,
  capCornerStep,
  findNearestCorner,
  findNearestEdge,
  getVisibleVideoRect,
} from './utils.js';

import {
  findDocumentQuad,
  isDocCandidate,
  enhanceAuto,
  removeShadow,
  superRes2x,
} from './detector.js';

// ------- Screen Management -------
const SCREENS = {
  CAPTURE: 'captureScreen',
  PREVIEW: 'previewScreen',
  EDIT: 'editScreen',
  OCR: 'ocrScreen'
};

let currentScreen = SCREENS.CAPTURE;

function showScreen(screenId, transition = 'fade') {
  const screens = document.querySelectorAll('.screen');
  const current = document.getElementById(currentScreen);
  const next = document.getElementById(screenId);
  
  if (!next || currentScreen === screenId) return;
  
  // Handle transitions
  if (transition === 'slide') {
    next.classList.add('slide-enter');
    current.classList.add('slide-exit');
  }
  
  // Switch active states
  current.classList.remove('active');
  next.classList.add('active');
  
  // Clean up transition classes after animation
  setTimeout(() => {
    next.classList.remove('slide-enter');
    current.classList.remove('slide-exit');
  }, 300);
  
  currentScreen = screenId;
  
  // Screen-specific initialization
  if (screenId === SCREENS.EDIT) {
    enterEditMode();
  } else if (screenId === SCREENS.CAPTURE) {
    // Resume detection when returning to capture
    if (!detectorRunning) {
      detectorRunning = true;
      requestAnimationFrame(loop);
    }
  }
}

// ------- Elements -------
const els = {
  // Capture screen
  cam: document.getElementById('cam'),
  overlay: document.getElementById('overlay'),
  status: document.getElementById('status'),
  btnCapture: document.getElementById('btnCapture'),
  btnTorch: document.getElementById('btnTorch'),
  btnSettings: document.getElementById('btnSettings'),
  callout: document.getElementById('callout'),
  calloutText: document.getElementById('calloutText'),
  flash: document.getElementById('flash'),
  
  // Preview screen
  preview: document.getElementById('preview'),
  previewStatus: document.getElementById('previewStatus'),
  btnRetake: document.getElementById('btnRetake'),
  btnEdit: document.getElementById('btnEdit'),
  btnOcr: document.getElementById('btnOcr'),
  btnSave: document.getElementById('btnSave'),
  btnFilter: document.getElementById('btnFilter'),
  filterMenu: document.getElementById('filterMenu'),
  fOriginal: document.getElementById('fOriginal'),
  fGray: document.getElementById('fGray'),
  fBinarize: document.getElementById('fBinarize'),
  
  // Edit screen
  editFrame: document.getElementById('editFrame'),
  editOverlay: document.getElementById('editOverlay'),
  editStatus: document.getElementById('editStatus'),
  editCallout: document.getElementById('editCallout'),
  editCalloutText: document.getElementById('editCalloutText'),
  btnCancelEdit: document.getElementById('btnCancelEdit'),
  btnApplyEdit: document.getElementById('btnApplyEdit'),
  
  // OCR screen
  ocrText: document.getElementById('ocrText'),
  ocrStatus: document.getElementById('ocrStatus'),
  btnBackFromOcr: document.getElementById('btnBackFromOcr'),
  btnCopyOcr: document.getElementById('btnCopyOcr'),
  btnShareOcr: document.getElementById('btnShareOcr'),
  
  // Settings modal
  settingsModal: document.getElementById('settingsModal'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  optAuto: document.getElementById('optAuto'),
  optFocus: document.getElementById('optFocus'),
  optEnhance: document.getElementById('optEnhance'),
  optShadow: document.getElementById('optShadow'),
  optHiRes: document.getElementById('optHiRes'),
  optSR: document.getElementById('optSR'),
};

// Loader overlay elements
const elsLib = {
  loader: document.getElementById('libLoader'),
  status: document.getElementById('libStatus'),
  hint: document.getElementById('libHint'),
};

function setLibStatus(msg){ if(elsLib?.status) elsLib.status.textContent = msg; }
function hideLib(){ if(elsLib?.loader) elsLib.loader.style.display = 'none'; }

// ------- State -------
let stream = null, track = null, detectorRunning = false;
let lastQuad = null, smoothQuad = null, stableCount = 0;
let autoMode = false, focusMode = 'continuous';
let detScale = { sx: 1, sy: 1 }, croppedCanvas = null;

const SMOOTH_ALPHA = 0.18;
let lockActive = false, lockFrames = 0;
const LOCK_HYST = 18;
let MAX_STEP_PX = 8;

// Detection canvas (reused)
const detCanvas = document.createElement('canvas');
const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });

// Edit mode state
let editMode = false;
let editQuad = null;
let originalQuad = null;
let originalFrameCanvas = null;
let activeCorner = -1;
let activeEdge = -1;
let isDragging = false;
let isDraggingEdge = false;
let edgeDragStart = null;
let visibleVideoBounds = null;

// Filter state
let filterMode = 'gray';

function setFilter(mode){
  filterMode = mode;
  
  // Update dropdown items
  [els.fOriginal, els.fGray, els.fBinarize].forEach(b=>b&&b.classList.remove('active'));
  const activeBtn = { original:els.fOriginal, gray:els.fGray, binary:els.fBinarize }[mode];
  activeBtn?.classList.add('active');
  
  // Update button text
  const filterNames = { original: 'Original', gray: 'Whiteboard', binary: 'B&W' };
  if(els.btnFilter){
    const arrow = els.filterMenu?.hidden !== false ? '▾' : '▴';
    els.btnFilter.textContent = `Filter: ${filterNames[mode]} ${arrow}`;
  }
  
  renderPreview();
}

// ------------ Camera ------------
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || 
              (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

async function initCamera(){
  if(!navigator.mediaDevices?.getUserMedia){
    els.status.textContent = 'Camera API not available';
    throw new Error('getUserMedia missing');
  }
  const insecure = location.protocol!=='https:' && !['localhost','127.0.0.1'].includes(location.hostname);
  if(insecure) {
    els.status.textContent = 'Use HTTPS or localhost for camera';
    throw new Error('Insecure context');
  }
  
  if(isIOS) {
    els.status.textContent = 'Requesting camera access…';
  }

  const tryStream = async (c)=>{ 
    try{ 
      return await navigator.mediaDevices.getUserMedia(c); 
    } catch(err) { 
      console.warn('Stream attempt failed:', err);
      return null; 
    } 
  };

  const videoConstraints = isIOS ? {
    facingMode: 'environment',
    width: { ideal: 1920 },
    height: { ideal: 1080 }
  } : {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    focusMode: { ideal: 'continuous' },
    focusDistance: { ideal: 0.5 }
  };

  let s = await tryStream({ video: videoConstraints, audio: false });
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
  els.cam.setAttribute('playsinline', 'true');
  els.cam.setAttribute('autoplay', 'true');
  els.cam.setAttribute('webkit-playsinline', 'true');
  els.cam.muted = true;
  
  try{ 
    await els.cam.play(); 
  } catch(playErr) {
    console.warn('Video play failed, attempting retry:', playErr);
    await new Promise(resolve => setTimeout(resolve, 100));
    try {
      await els.cam.play();
    } catch(retryErr) {
      console.error('Video play retry failed:', retryErr);
      els.status.textContent = 'Camera ready (tap to start)';
    }
  }

  stream = s;
  track = s.getVideoTracks()[0];
  
  await applyFocusMode(els.optFocus?.checked ? 'continuous' : 'manual');
  
  els.status.textContent = 'Camera ready';
}

// ------------ Main loop ------------
function loop(){
  if(!detectorRunning) return;
  if(els.cam.readyState < 2){ requestAnimationFrame(loop); return; }

  const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
  
  if (vw === 0 || vh === 0) {
    requestAnimationFrame(loop);
    return;
  }
  
  const maxDim = 1440;
  const scale = Math.min(1, maxDim/Math.max(vw,vh));
  const dw = Math.round(vw*scale), dh = Math.round(vh*scale);
  detScale = { sx: vw/dw, sy: vh/dh };

  detCanvas.width = dw; detCanvas.height = dh;
  detCtx.drawImage(els.cam, 0, 0, dw, dh);
  const src = cv.imread(detCanvas);
  
  const quad = findDocumentQuad(src);

  if(quad && quad.length === 4 && quad.every(p => p && typeof p.x === 'number' && typeof p.y === 'number')){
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

    const overlayQuad = videoToOverlayPoints(
      smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })),
      els.cam, els.overlay
    );
    
    drawOverlay(els.overlay, overlayQuad, stableCount, false, -1, null, -1);

    const same = lastQuad ? iouBox(bboxFromQuad(lastQuad), bboxFromQuad(quad)) > 0.85 : false;
    lockFrames = same ? Math.min(lockFrames+1,60) : Math.max(lockFrames-1,0);
    lockActive = lockFrames > LOCK_HYST;
    stableCount = (cand.ok && lockActive) ? Math.min(stableCount+1,60) : 0;
    lastQuad = quad;

    if(els.callout && els.calloutText){
      els.callout.hidden = false;
      let message = cand.ok ? 'Hold steady…' : cand.reason;
      
      if(focusMode === 'continuous' && cand.ok){
        message = '🎯 Focusing… ' + message;
        els.callout.classList.add('focusing');
      } else {
        els.callout.classList.remove('focusing');
      }
      
      els.calloutText.textContent = message;
    }

    if(autoMode && cand.ok && lockActive && stableCount>15){
      const scaled = smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy }));
      captureWithQuad(scaled);
      stableCount = 0;
    }
  } else {
    drawOverlay(els.overlay, null, 0, false, -1, null, -1);
    stableCount = 0; lastQuad = null; smoothQuad = null; lockActive = false; lockFrames = 0;
    if(els.callout) els.callout.hidden = true;
  }

  src.delete();
  requestAnimationFrame(loop);
}

// ------------ Capture / filters / OCR ------------
async function captureWithQuad(quad){
  originalQuad = quad ? quad.map(p => ({x: p.x, y: p.y})) : null;
  
  if(els.flash){
    els.flash.classList.add('show'); els.flash.hidden = false;
    setTimeout(()=>{ els.flash.classList.remove('show'); els.flash.hidden = true; }, 150);
  }
  if(navigator.vibrate) try{ navigator.vibrate(30); }catch{}

  const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
  const srcCanvas = document.createElement('canvas'); srcCanvas.width = vw; srcCanvas.height = vh;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently:true });
  sctx.drawImage(els.cam, 0, 0, vw, vh);

  originalFrameCanvas = document.createElement('canvas');
  originalFrameCanvas.width = vw;
  originalFrameCanvas.height = vh;
  const origCtx = originalFrameCanvas.getContext('2d');
  origCtx.drawImage(srcCanvas, 0, 0);

  if(!quad || !quad.every(p => p && typeof p.x === 'number' && typeof p.y === 'number')){
    croppedCanvas = srcCanvas;
  } else {
    try {
      const wTop = Math.hypot(quad[1].x-quad[0].x, quad[1].y-quad[0].y);
      const wBot = Math.hypot(quad[2].x-quad[3].x, quad[2].y-quad[3].y);
      const hLeft = Math.hypot(quad[3].x-quad[0].x, quad[3].y-quad[0].y);
      const hRight= Math.hypot(quad[2].x-quad[1].x, quad[2].y-quad[1].y);
      const dstW = Math.round(Math.max(wTop, wBot));
      const dstH = Math.round(Math.max(hLeft, hRight));
      
      if (dstW <= 0 || dstH <= 0 || dstW > 10000 || dstH > 10000) {
        console.warn('Invalid crop dimensions, using full image');
        croppedCanvas = srcCanvas;
      } else {
        const dstCanvas = document.createElement('canvas'); 
        dstCanvas.width = dstW; 
        dstCanvas.height = dstH;

        const srcMat = cv.imread(srcCanvas), dstMat = new cv.Mat();
        
        const srcPts = cv.matFromArray(4,1,cv.CV_32FC2,[
          quad[0].x, quad[0].y,
          quad[1].x, quad[1].y,
          quad[2].x, quad[2].y,
          quad[3].x, quad[3].y
        ]);
        const dstPts = cv.matFromArray(4,1,cv.CV_32FC2,[
          0, 0,
          dstW, 0,
          dstW, dstH,
          0, dstH
        ]);
        
        const M = cv.getPerspectiveTransform(srcPts, dstPts);
        cv.warpPerspective(srcMat, dstMat, M, new cv.Size(dstW, dstH), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar());
        cv.imshow(dstCanvas, dstMat);
        
        srcMat.delete(); dstMat.delete(); srcPts.delete(); dstPts.delete(); M.delete();
        croppedCanvas = dstCanvas;
      }
    } catch (e) {
      console.error('Perspective transform failed:', e);
      croppedCanvas = srcCanvas;
    }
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
  
  // Pause detection while in preview
  detectorRunning = false;
  
  // Show preview screen
  showScreen(SCREENS.PREVIEW, 'slide');
  els.previewStatus.textContent = 'Document captured';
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
    els.ocrStatus.textContent = tWorker ? 'Recognizing text…' : 'Loading OCR…';
    if(!tWorker){
      tWorker = await Tesseract.createWorker('eng', 1);
      await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' });
    }
    const { data:{ text } } = await tWorker.recognize(croppedCanvas);
    els.ocrText.value = text.trim();
    els.ocrStatus.textContent = 'Text recognized';
    
    // Show OCR screen
    showScreen(SCREENS.OCR, 'slide');
  }catch(err){
    console.error('OCR error:', err);
    els.ocrStatus.textContent = 'OCR failed';
  }
}

// Focus mode control
async function applyFocusMode(mode){
  try{
    if(!track) return;
    const caps = track.getCapabilities?.();
    
    if(!caps?.focusMode && !caps?.focusDistance){
      console.log('Focus control not supported on this device');
      focusMode = mode;
      return;
    }
    
    const constraints = { advanced: [] };
    
    if(mode === 'continuous'){
      if(caps?.focusMode && caps.focusMode.includes('continuous')){
        constraints.advanced.push({ focusMode: 'continuous' });
      }
      if(caps?.focusDistance){
        constraints.advanced.push({ focusDistance: 0.5 });
      }
    } else if(mode === 'manual'){
      if(caps?.focusMode && caps.focusMode.includes('manual')){
        constraints.advanced.push({ focusMode: 'manual' });
      }
    }
    
    if(constraints.advanced.length > 0){
      await track.applyConstraints(constraints);
    }
    
    focusMode = mode;
  }catch(e){
    console.warn('Focus mode update failed:', e);
    focusMode = mode;
  }
}

// Torch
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

// Save
function saveJpg(){
  if(!croppedCanvas) return;
  
  let canvasToSave = croppedCanvas;
  
  if(filterMode !== 'original'){
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = croppedCanvas.width;
    tempCanvas.height = croppedCanvas.height;
    
    if(filterMode === 'gray'){
      const src = cv.imread(croppedCanvas);
      const gray = new cv.Mat();
      const rgba = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.cvtColor(gray, rgba, cv.COLOR_GRAY2RGBA);
      cv.imshow(tempCanvas, rgba);
      src.delete(); gray.delete(); rgba.delete();
      canvasToSave = tempCanvas;
    } else if(filterMode === 'binary'){
      const src = cv.imread(croppedCanvas);
      const gray = new cv.Mat();
      const binary = new cv.Mat();
      const rgba = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.adaptiveThreshold(gray, binary, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 21, 10);
      cv.cvtColor(binary, rgba, cv.COLOR_GRAY2RGBA);
      cv.imshow(tempCanvas, rgba);
      src.delete(); gray.delete(); binary.delete(); rgba.delete();
      canvasToSave = tempCanvas;
    }
  }
  
  const a = document.createElement('a');
  a.download = 'scan.jpg';
  a.href = canvasToSave.toDataURL('image/jpeg', 0.9);
  a.click();
  els.previewStatus.textContent = 'Saved!';
}

// ------------ Edit Mode ------------
function enterEditMode() {
  if (!originalQuad || !originalFrameCanvas) return;
  
  editMode = true;
  
  // Calculate visible video bounds
  visibleVideoBounds = getVisibleVideoRect(els.cam, els.editOverlay);
  if (!visibleVideoBounds) {
    console.error('Could not calculate visible video bounds');
    editMode = false;
    return;
  }
  
  // Convert original quad to overlay coordinates
  editQuad = videoToOverlayPoints(originalQuad, els.cam, els.editOverlay);
  
  // Clamp corners to visible bounds
  const margin = 10;
  editQuad = editQuad.map(p => ({
    x: Math.max(visibleVideoBounds.offsetX + margin, 
                Math.min(visibleVideoBounds.offsetX + visibleVideoBounds.width - margin, p.x)),
    y: Math.max(visibleVideoBounds.offsetY + margin, 
                Math.min(visibleVideoBounds.offsetY + visibleVideoBounds.height - margin, p.y))
  }));
  
  // Display frozen frame
  const vw = originalFrameCanvas.width;
  const vh = originalFrameCanvas.height;
  els.editFrame.width = vw;
  els.editFrame.height = vh;
  const ctx = els.editFrame.getContext('2d');
  ctx.drawImage(originalFrameCanvas, 0, 0);
  
  // Setup edit overlay dimensions
  updateOverlayDimensions(els.editOverlay);
  
  // Show helpful callout
  if (els.editCallout && els.editCalloutText) {
    els.editCallout.hidden = false;
    els.editCalloutText.textContent = 'Drag corners or edges to adjust document';
  }
  
  // Start edit mode animation loop
  function editModeLoop() {
    if (!editMode || !editQuad) return;
    drawOverlay(els.editOverlay, editQuad, 0, true, activeCorner, visibleVideoBounds, activeEdge);
    requestAnimationFrame(editModeLoop);
  }
  requestAnimationFrame(editModeLoop);
  
  els.editStatus.textContent = 'Drag corners to adjust';
}

function exitEditMode(apply = false) {
  editMode = false;
  isDragging = false;
  isDraggingEdge = false;
  activeCorner = -1;
  activeEdge = -1;
  edgeDragStart = null;
  
  if (apply && editQuad) {
    // Convert edited overlay quad back to video coordinates
    const visibleRect = getVisibleVideoRect(els.cam, els.editOverlay);
    if (visibleRect) {
      const adjustedQuad = editQuad.map(p => ({
        x: (p.x - visibleRect.offsetX) / visibleRect.scaleX,
        y: (p.y - visibleRect.offsetY) / visibleRect.scaleY
      }));
      
      originalQuad = adjustedQuad;
      els.previewStatus.textContent = 'Applying changes...';
      
      // Re-crop with adjusted quad
      captureWithQuad(adjustedQuad).then(() => {
        // Return to preview screen after applying
        showScreen(SCREENS.PREVIEW, 'slide');
      });
    }
  } else {
    // Return to preview without changes
    showScreen(SCREENS.PREVIEW, 'slide');
    els.previewStatus.textContent = 'Edit cancelled';
  }
  
  editQuad = null;
  visibleVideoBounds = null;
}

function updateOverlayDimensions(overlayEl) {
  const rect = overlayEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  
  const newWidth = rect.width * dpr;
  const newHeight = rect.height * dpr;
  
  if (overlayEl.width !== newWidth || overlayEl.height !== newHeight) {
    overlayEl.width = newWidth;
    overlayEl.height = newHeight;
    overlayEl.style.width = rect.width + 'px';
    overlayEl.style.height = rect.height + 'px';
  }
}

// Edit mode pointer handlers
function handleEditPointerStart(e) {
  if (!editMode || !editQuad) return;
  
  e.preventDefault();
  e.stopPropagation();
  
  const rect = els.editOverlay.getBoundingClientRect();
  const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
  const y = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
  
  const cornerThreshold = e.touches ? 80 : 60;
  activeCorner = findNearestCorner(editQuad, x, y, cornerThreshold);
  
  if (activeCorner >= 0) {
    isDragging = true;
    isDraggingEdge = false;
    activeEdge = -1;
    const cornerNames = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
    els.editStatus.textContent = `Adjusting ${cornerNames[activeCorner]} corner`;
  } else {
    const edgeThreshold = e.touches ? 40 : 30;
    activeEdge = findNearestEdge(editQuad, x, y, edgeThreshold);
    
    if (activeEdge >= 0) {
      isDragging = false;
      isDraggingEdge = true;
      activeCorner = -1;
      edgeDragStart = { x, y };
      const edgeNames = ['top edge', 'right edge', 'bottom edge', 'left edge'];
      els.editStatus.textContent = `Adjusting ${edgeNames[activeEdge]}`;
    }
  }
}

function handleEditPointerMove(e) {
  if (!editMode || !editQuad) return;
  
  const rect = els.editOverlay.getBoundingClientRect();
  const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
  const y = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
  
  if (isDragging && activeCorner >= 0) {
    e.preventDefault();
    e.stopPropagation();
    
    const margin = 10;
    
    if (visibleVideoBounds) {
      const minX = visibleVideoBounds.offsetX + margin;
      const maxX = visibleVideoBounds.offsetX + visibleVideoBounds.width - margin;
      const minY = visibleVideoBounds.offsetY + margin;
      const maxY = visibleVideoBounds.offsetY + visibleVideoBounds.height - margin;
      
      editQuad[activeCorner] = {
        x: Math.max(minX, Math.min(maxX, x)),
        y: Math.max(minY, Math.min(maxY, y))
      };
    }
  }
  
  if (isDraggingEdge && activeEdge >= 0 && edgeDragStart) {
    e.preventDefault();
    e.stopPropagation();
    
    const dx = x - edgeDragStart.x;
    const dy = y - edgeDragStart.y;
    
    const c1Index = activeEdge;
    const c2Index = (activeEdge + 1) % 4;
    
    const margin = 10;
    const newCorners = [c1Index, c2Index].map(idx => {
      const newX = editQuad[idx].x + dx;
      const newY = editQuad[idx].y + dy;
      
      if (visibleVideoBounds) {
        const minX = visibleVideoBounds.offsetX + margin;
        const maxX = visibleVideoBounds.offsetX + visibleVideoBounds.width - margin;
        const minY = visibleVideoBounds.offsetY + margin;
        const maxY = visibleVideoBounds.offsetY + visibleVideoBounds.height - margin;
        
        return {
          x: Math.max(minX, Math.min(maxX, newX)),
          y: Math.max(minY, Math.min(maxY, newY))
        };
      }
      return { x: newX, y: newY };
    });
    
    editQuad[c1Index] = newCorners[0];
    editQuad[c2Index] = newCorners[1];
    
    edgeDragStart = { x, y };
  }
}

function handleEditPointerEnd(e) {
  if (!editMode || !editQuad) return;
  
  if (isDragging || isDraggingEdge) {
    e.preventDefault();
    e.stopPropagation();
  }
  
  isDragging = false;
  isDraggingEdge = false;
  activeCorner = -1;
  activeEdge = -1;
  edgeDragStart = null;
  
  els.editStatus.textContent = 'Drag corners to adjust, then tap Apply';
}

// ------------ Wire & Boot ------------
function wire(){
  // Capture screen
  els.btnCapture?.addEventListener('click', ()=>{
    const q = smoothQuad ? smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })) : lastQuad;
    captureWithQuad(q);
  });
  
  els.btnTorch?.addEventListener('click', toggleTorch);
  
  els.btnSettings?.addEventListener('click', ()=>{
    els.settingsModal.hidden = false;
  });
  
  // Preview screen
  els.btnRetake?.addEventListener('click', ()=>{
    croppedCanvas = null;
    originalQuad = null;
    originalFrameCanvas = null;
    showScreen(SCREENS.CAPTURE, 'slide');
    els.status.textContent = 'Ready to capture';
  });
  
  els.btnEdit?.addEventListener('click', ()=>{
    if (originalQuad) {
      showScreen(SCREENS.EDIT, 'slide');
    } else {
      els.previewStatus.textContent = 'No quad to edit';
    }
  });
  
  els.btnOcr?.addEventListener('click', runOcr);
  els.btnSave?.addEventListener('click', saveJpg);
  
  // Filter dropdown
  els.btnFilter?.addEventListener('click', (e)=>{
    e.stopPropagation();
    const isHidden = els.filterMenu.hidden;
    els.filterMenu.hidden = !isHidden;
    const currentFilter = filterMode === 'original' ? 'Original' : filterMode === 'gray' ? 'Whiteboard' : 'B&W';
    els.btnFilter.textContent = `Filter: ${currentFilter} ${isHidden ? '▴' : '▾'}`;
  });
  
  els.fOriginal?.addEventListener('click', ()=>{ setFilter('original'); els.filterMenu.hidden = true; });
  els.fGray?.addEventListener('click', ()=>{ setFilter('gray'); els.filterMenu.hidden = true; });
  els.fBinarize?.addEventListener('click', ()=>{ setFilter('binary'); els.filterMenu.hidden = true; });
  
  document.addEventListener('click', (e)=>{
    if(els.filterMenu && !els.filterMenu.hidden && 
       !els.filterMenu.contains(e.target) && 
       e.target !== els.btnFilter){
      els.filterMenu.hidden = true;
      const currentFilter = filterMode === 'original' ? 'Original' : filterMode === 'gray' ? 'Whiteboard' : 'B&W';
      els.btnFilter.textContent = `Filter: ${currentFilter} ▾`;
    }
  });
  
  // Edit screen
  els.btnCancelEdit?.addEventListener('click', ()=> exitEditMode(false));
  els.btnApplyEdit?.addEventListener('click', ()=> exitEditMode(true));
  
  // Edit overlay pointer events
  els.editOverlay?.addEventListener('pointerdown', handleEditPointerStart);
  els.editOverlay?.addEventListener('pointermove', handleEditPointerMove);
  els.editOverlay?.addEventListener('pointerup', handleEditPointerEnd);
  els.editOverlay?.addEventListener('pointercancel', handleEditPointerEnd);
  
  els.editOverlay?.addEventListener('touchstart', handleEditPointerStart, { passive: false });
  els.editOverlay?.addEventListener('touchmove', handleEditPointerMove, { passive: false });
  els.editOverlay?.addEventListener('touchend', handleEditPointerEnd, { passive: false });
  els.editOverlay?.addEventListener('touchcancel', handleEditPointerEnd, { passive: false });
  
  // OCR screen
  els.btnBackFromOcr?.addEventListener('click', ()=>{
    showScreen(SCREENS.PREVIEW, 'slide');
  });
  
  els.btnCopyOcr?.addEventListener('click', async ()=>{
    try {
      await navigator.clipboard.writeText(els.ocrText.value);
      els.ocrStatus.textContent = 'Text copied!';
      setTimeout(() => els.ocrStatus.textContent = '', 2000);
    } catch (err) {
      console.error('Copy failed:', err);
      els.ocrStatus.textContent = 'Copy failed';
    }
  });
  
  els.btnShareOcr?.addEventListener('click', async ()=>{
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Scanned Text',
          text: els.ocrText.value
        });
        els.ocrStatus.textContent = 'Shared!';
      } catch (err) {
        if (err.name !== 'AbortError') {
          console.error('Share failed:', err);
          els.ocrStatus.textContent = 'Share failed';
        }
      }
    } else {
      els.ocrStatus.textContent = 'Share not supported';
    }
  });
  
  // Settings modal
  els.btnCloseSettings?.addEventListener('click', ()=>{
    els.settingsModal.hidden = true;
  });
  
  els.optAuto?.addEventListener('change', (e)=>{
    autoMode = e.target.checked;
    els.status.textContent = autoMode ? 'Auto-capture: On' : 'Auto-capture: Off';
  });
  
  els.optFocus?.addEventListener('change', (e)=>{
    applyFocusMode(e.target.checked ? 'continuous' : 'manual');
    els.status.textContent = e.target.checked ? 'Focus: Auto' : 'Focus: Manual';
  });
  
  // Close settings when clicking outside
  els.settingsModal?.addEventListener('click', (e)=>{
    if (e.target === els.settingsModal) {
      els.settingsModal.hidden = true;
    }
  });
  
  // Overlay dimensions update
  window.addEventListener('resize', ()=>{
    updateOverlayDimensions(els.overlay);
    if (editMode && els.editOverlay) {
      updateOverlayDimensions(els.editOverlay);
    }
  });
}

function boot(){
  setLibStatus('Loading OpenCV…');
  
  // Hide all modals and ensure only capture screen is visible
  if(els.settingsModal) els.settingsModal.hidden = true;
  if(els.filterMenu) els.filterMenu.hidden = true;

  const cvReady = new Promise(res=>{
    if(window.cv && cv.getBuildInformation) return res();
    const t = setInterval(()=>{
      if(window.cv && cv.getBuildInformation){
        clearInterval(t); res();
      }
    }, 50);
  });

  let cameraInitialized = false;
  const camReady = initCamera()
    .then(()=> { 
      cameraInitialized = true;
      setLibStatus('Camera ready — finishing OpenCV…');
    })
    .catch((err)=> { 
      console.error('Camera initialization failed:', err);
      setLibStatus('Camera access failed');
      if(isIOS && !cameraInitialized) {
        els.status.textContent = 'Tap Capture to enable camera';
      }
    });

  Promise.all([cvReady, camReady]).then(async ()=>{
    setLibStatus('Initializing…');
    
    updateOverlayDimensions(els.overlay);
    updateOverlayDimensions(els.editOverlay);

    if(cameraInitialized) {
      detectorRunning = true;
      requestAnimationFrame(loop);
    } else if(isIOS) {
      const retryCameraInit = async () => {
        try {
          await initCamera();
          cameraInitialized = true;
          detectorRunning = true;
          requestAnimationFrame(loop);
          els.status.textContent = 'Camera ready';
          els.btnCapture.removeEventListener('click', retryCameraInit);
        } catch(err) {
          console.error('Camera retry failed:', err);
          els.status.textContent = 'Camera access denied';
        }
      };
      els.btnCapture.addEventListener('click', retryCameraInit, { once: false });
    }

    try{
      tWorker = await Tesseract.createWorker('eng', 1);
      await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' });
      if(cameraInitialized) {
        els.status.textContent = 'Camera & OCR ready';
      }
    }catch{/* ignore */}

    hideLib();
  });

  setFilter('gray');
  wire();
}

document.addEventListener('DOMContentLoaded', boot);
