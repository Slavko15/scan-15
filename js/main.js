// main.js (ES module) — Camera + UI + loop + capture + OCR + OpenCV loader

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

// ------- Elements -------
const els = {
  cam: document.getElementById('cam'),
  overlay: document.getElementById('overlay'),
  editFrame: document.getElementById('editFrame'),
  status: document.getElementById('status'),

  btnCapture: document.getElementById('btnCapture'),
  btnTorch: document.getElementById('btnTorch'),
  btnAuto: document.getElementById('btnAuto'),
  btnFocus: document.getElementById('btnFocus'),
  btnOcr: document.getElementById('btnOcr'),

  sheet: document.getElementById('sheet'),
  preview: document.getElementById('preview'),
  emptyPreview: document.getElementById('emptyPreview'),
  btnRetake: document.getElementById('btnRetake'),
  btnSave: document.getElementById('btnSave'),
  btnAdjust: document.getElementById('btnAdjust'),
  btnApply: document.getElementById('btnApply'),
  btnCancel: document.getElementById('btnCancel'),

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

  btnFilter: document.getElementById('btnFilter'),
  filterMenu: document.getElementById('filterMenu'),
  btnOptions: document.getElementById('btnOptions'),
  optionsMenu: document.getElementById('optionsMenu'),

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
let focusMode = 'continuous'; // 'continuous' or 'manual'
let detScale = { sx: 1, sy: 1 }, croppedCanvas = null;

const SMOOTH_ALPHA = 0.18;
let lockActive = false, lockFrames = 0;
const LOCK_HYST = 18;
let MAX_STEP_PX = 8; // set to 6 if you still see jitter

// detection canvas (reused)
const detCanvas = document.createElement('canvas');
const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });

// Manual corner adjustment state
let editMode = false;
let editQuad = null; // Quad in overlay coordinates for editing
let originalQuad = null; // Quad in video coordinates before editing
let originalFrameCanvas = null; // Original uncropped frame for edit mode display
let activeCorner = -1;
let activeEdge = -1; // Currently selected edge (0-3)
let isDragging = false;
let isDraggingEdge = false; // True when dragging an edge
let edgeDragStart = null; // Store initial position when starting edge drag
let resizeDebounceTimer = null;
let lastVideoWidth = 0;
let lastVideoHeight = 0;
let visibleVideoBounds = null; // Cache visible video rectangle for edit mode constraints

// filter UI
let filterMode = 'gray'; // Default to grayscale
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
// Detect iOS for platform-specific handling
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
  
  // iOS-specific: Inform user that camera permission is needed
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

  // Enhanced constraints with autofocus for document scanning
  // iOS Safari has better support for simplified constraints
  const videoConstraints = isIOS ? {
    facingMode: 'environment', // iOS prefers exact match over ideal
    width: { ideal: 1920 },
    height: { ideal: 1080 }
  } : {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    focusMode: { ideal: 'continuous' },
    focusDistance: { ideal: 0.5 } // Mid-range focus for documents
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
  // iOS Safari requires these attributes to be set for camera to work properly
  els.cam.setAttribute('playsinline', 'true');
  els.cam.setAttribute('autoplay', 'true');
  els.cam.setAttribute('webkit-playsinline', 'true'); // Legacy iOS support
  els.cam.muted = true;
  
  // iOS requires explicit play() call and proper error handling
  try{ 
    await els.cam.play(); 
  } catch(playErr) {
    console.warn('Video play failed, attempting retry:', playErr);
    // Sometimes iOS needs a small delay before play() works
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
  
  // Apply initial focus settings for document scanning
  await applyFocusMode('continuous');
  
  els.status.textContent = 'Camera ready';
}

// ------------ Main loop ------------
function loop(){
  if(!detectorRunning) return;
  if(els.cam.readyState < 2){ requestAnimationFrame(loop); return; }

  const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
  
  // Check if video dimensions are valid before proceeding
  if (vw === 0 || vh === 0) {
    requestAnimationFrame(loop);
    return;
  }
  
  // Track video dimension changes to recalculate overlay
  if (vw !== lastVideoWidth || vh !== lastVideoHeight) {
    lastVideoWidth = vw;
    lastVideoHeight = vh;
    updateOverlayDimensions();
  }
  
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

    // detection → video → overlay
    const overlayQuad = videoToOverlayPoints(
      smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })),
      els.cam, els.overlay
    );
    // Don't update overlay if in edit mode
    if (!editMode) {
      drawOverlay(els.overlay, overlayQuad, stableCount, false, -1, null, -1);
    }

    const same = lastQuad ? iouBox(bboxFromQuad(lastQuad), bboxFromQuad(quad)) > 0.85 : false;
    lockFrames = same ? Math.min(lockFrames+1,60) : Math.max(lockFrames-1,0);
    lockActive = lockFrames > LOCK_HYST;
    stableCount = (cand.ok && lockActive) ? Math.min(stableCount+1,60) : 0;
    lastQuad = quad;

    if(els.callout && els.calloutText){
      els.callout.hidden = false;
      let message = cand.ok ? 'Hold steady…' : cand.reason;
      
      // Add focus indicator when in continuous mode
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
    if (!editMode) {
      drawOverlay(els.overlay, null, 0, false, -1, null, -1);
    }
    stableCount = 0; lastQuad = null; smoothQuad = null; lockActive = false; lockFrames = 0;
    if(els.callout) els.callout.hidden = true;
  }

  src.delete();
  requestAnimationFrame(loop);
}

// ------------ Capture / filters / OCR ------------
async function captureWithQuad(quad){
  // Store original quad for potential editing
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

  // Store original uncropped frame for edit mode
  // This allows users to see the exact frame they captured when editing corners
  originalFrameCanvas = document.createElement('canvas');
  originalFrameCanvas.width = vw;
  originalFrameCanvas.height = vh;
  const origCtx = originalFrameCanvas.getContext('2d');
  origCtx.drawImage(srcCanvas, 0, 0);

  if(!quad || !quad.every(p => p && typeof p.x === 'number' && typeof p.y === 'number')){
    // No valid quad detected, use full image
    croppedCanvas = srcCanvas;
  } else {
    try {
      // Calculate dimensions based on quad edges
      const wTop = Math.hypot(quad[1].x-quad[0].x, quad[1].y-quad[0].y);
      const wBot = Math.hypot(quad[2].x-quad[3].x, quad[2].y-quad[3].y);
      const hLeft = Math.hypot(quad[3].x-quad[0].x, quad[3].y-quad[0].y);
      const hRight= Math.hypot(quad[2].x-quad[1].x, quad[2].y-quad[1].y);
      const dstW = Math.round(Math.max(wTop, wBot));
      const dstH = Math.round(Math.max(hLeft, hRight));
      
      // Validate dimensions
      if (dstW <= 0 || dstH <= 0 || dstW > 10000 || dstH > 10000) {
        console.warn('Invalid crop dimensions, using full image');
        croppedCanvas = srcCanvas;
      } else {
        const dstCanvas = document.createElement('canvas'); 
        dstCanvas.width = dstW; 
        dstCanvas.height = dstH;

        const srcMat = cv.imread(srcCanvas), dstMat = new cv.Mat();
        
        // Ensure quad points are ordered: TL, TR, BR, BL
        const srcPts = cv.matFromArray(4,1,cv.CV_32FC2,[
          quad[0].x, quad[0].y,  // Top-left
          quad[1].x, quad[1].y,  // Top-right
          quad[2].x, quad[2].y,  // Bottom-right
          quad[3].x, quad[3].y   // Bottom-left
        ]);
        const dstPts = cv.matFromArray(4,1,cv.CV_32FC2,[
          0, 0,           // Top-left
          dstW, 0,        // Top-right
          dstW, dstH,     // Bottom-right
          0, dstH         // Bottom-left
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
  els.sheet.hidden = false;
  if(els.backdrop) els.backdrop.hidden = false;
  
  // Hide empty preview message when we have a capture
  if(els.emptyPreview) els.emptyPreview.classList.add('hidden');
  
  // Make sheet fullscreen when showing captured content
  if(els.sheet) els.sheet.classList.add('fullscreen');
  
  // Show Adjust button only if we have a quad
  if (els.btnAdjust) {
    els.btnAdjust.hidden = !originalQuad;
  }
  
  // Clear and hide OCR text when new capture happens
  if (els.ocrText) {
    els.ocrText.value = '';
    els.ocrText.classList.remove('visible');
  }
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
  
  // If OCR text is already visible and has content, hide it (toggle behavior)
  if(els.ocrText.classList.contains('visible') && els.ocrText.value.trim()){
    els.ocrText.classList.remove('visible');
    els.status.textContent = 'OCR text hidden';
    return;
  }
  
  try{
    els.status.textContent = tWorker ? 'OCR recognizing…' : 'OCR loading…';
    if(!tWorker){
      tWorker = await Tesseract.createWorker('eng', 1);
      await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' });
    }
    const { data:{ text } } = await tWorker.recognize(croppedCanvas);
    els.ocrText.value = text.trim();
    els.ocrText.classList.add('visible'); // Show OCR text
    els.status.textContent = 'OCR done';
  }catch{
    els.status.textContent = 'OCR error';
  }
}

// Focus mode control for document scanning
async function applyFocusMode(mode){
  try{
    if(!track) return;
    const caps = track.getCapabilities?.();
    
    // Check if focus modes are supported
    if(!caps?.focusMode && !caps?.focusDistance){
      console.log('Focus control not supported on this device');
      focusMode = mode; // Update state even if not supported for UI consistency
      return;
    }
    
    const constraints = { advanced: [] };
    
    if(mode === 'continuous'){
      // Continuous autofocus for document scanning
      if(caps?.focusMode && caps.focusMode.includes('continuous')){
        constraints.advanced.push({ focusMode: 'continuous' });
      }
      if(caps?.focusDistance){
        // Set mid-range focus distance ideal for documents (30-50cm)
        constraints.advanced.push({ focusDistance: 0.5 });
      }
    } else if(mode === 'manual'){
      // Manual focus mode
      if(caps?.focusMode && caps.focusMode.includes('manual')){
        constraints.advanced.push({ focusMode: 'manual' });
      }
    }
    
    if(constraints.advanced.length > 0){
      await track.applyConstraints(constraints);
    }
    
    // Always update the focus mode state for UI consistency
    focusMode = mode;
  }catch(e){
    console.warn('Focus mode update failed:', e);
    // Still update the mode for UI consistency even on error
    focusMode = mode;
  }
}

async function toggleFocusMode(){
  const newMode = focusMode === 'continuous' ? 'manual' : 'continuous';
  await applyFocusMode(newMode);
  
  // Update button state
  if(els.btnFocus){
    els.btnFocus.classList.toggle('primary', focusMode === 'continuous');
  }
  
  const modeText = focusMode === 'continuous' ? 'Auto-focus' : 'Manual';
  els.status.textContent = `Focus: ${modeText}`;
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
  
  // Apply the current filter before saving
  let canvasToSave = croppedCanvas;
  
  if(filterMode !== 'original'){
    // Create a temporary canvas to apply the filter
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = croppedCanvas.width;
    tempCanvas.height = croppedCanvas.height;
    const tempCtx = tempCanvas.getContext('2d');
    
    if(filterMode === 'gray'){
      // Apply grayscale filter
      const src = cv.imread(croppedCanvas);
      const gray = new cv.Mat();
      const rgba = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.cvtColor(gray, rgba, cv.COLOR_GRAY2RGBA);
      cv.imshow(tempCanvas, rgba);
      src.delete();
      gray.delete();
      rgba.delete();
      canvasToSave = tempCanvas;
    } else if(filterMode === 'binary'){
      // Apply binarize filter
      const src = cv.imread(croppedCanvas);
      const gray = new cv.Mat();
      const binary = new cv.Mat();
      const rgba = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.adaptiveThreshold(gray, binary, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 21, 10);
      cv.cvtColor(binary, rgba, cv.COLOR_GRAY2RGBA);
      cv.imshow(tempCanvas, rgba);
      src.delete();
      gray.delete();
      binary.delete();
      rgba.delete();
      canvasToSave = tempCanvas;
    }
  }
  
  const a = document.createElement('a');
  a.download = 'scan.jpg';
  a.href = canvasToSave.toDataURL('image/jpeg', 0.9);
  a.click();
  if(els.backdrop) els.backdrop.hidden = true;
}

// ------------ Manual Corner Adjustment ------------
function enterEditMode() {
  if (!originalQuad) return;
  
  // Verify buttons exist
  if (!els.btnApply || !els.btnCancel) {
    console.error('❌ Apply or Cancel buttons not found in DOM');
    return;
  }
  
  console.log('🔧 Entering edit mode...');
  editMode = true;
  detectorRunning = false; // Pause detection while editing
  
  // Calculate and cache visible video bounds for constraining corners
  visibleVideoBounds = getVisibleVideoRect(els.cam, els.overlay);
  if (!visibleVideoBounds) {
    console.error('❌ Could not calculate visible video bounds');
    editMode = false;
    detectorRunning = true;
    return;
  }
  console.log('📐 Visible video bounds:', visibleVideoBounds);
  
  // Convert original quad to overlay coordinates for editing
  editQuad = videoToOverlayPoints(originalQuad, els.cam, els.overlay);
  
  // Validate that all corners are within reasonable bounds
  // If any corner is outside visible area, clamp it to visible bounds with margin
  const margin = 10; // Small margin from edge
  let clampedCount = 0;
  editQuad = editQuad.map((p, idx) => {
    const origX = p.x, origY = p.y;
    const clampedX = Math.max(visibleVideoBounds.offsetX + margin, 
                Math.min(visibleVideoBounds.offsetX + visibleVideoBounds.width - margin, p.x));
    const clampedY = Math.max(visibleVideoBounds.offsetY + margin, 
                Math.min(visibleVideoBounds.offsetY + visibleVideoBounds.height - margin, p.y));
    
    if (origX !== clampedX || origY !== clampedY) {
      clampedCount++;
      console.log(`📍 Corner ${idx + 1} was at edge - adjusted from (${origX.toFixed(1)}, ${origY.toFixed(1)}) to (${clampedX.toFixed(1)}, ${clampedY.toFixed(1)})`);
    }
    
    return { x: clampedX, y: clampedY };
  });
  
  if (clampedCount > 0) {
    console.log(`⚠️  ${clampedCount} corner(s) were near/beyond edges and have been adjusted to visible area`);
  }
  
  // Display frozen original frame instead of live camera
  // This ensures edit dots align perfectly with the captured document
  if (els.editFrame && originalFrameCanvas) {
    const vw = originalFrameCanvas.width;
    const vh = originalFrameCanvas.height;
    els.editFrame.width = vw;
    els.editFrame.height = vh;
    const ctx = els.editFrame.getContext('2d');
    ctx.drawImage(originalFrameCanvas, 0, 0);
    els.editFrame.style.display = 'block'; // Show frozen frame
  }
  
  // Hide live camera feed during edit mode
  if (els.cam) {
    els.cam.style.opacity = '0';
  }
  
  // Update UI
  els.overlay.style.pointerEvents = 'auto';
  els.overlay.classList.add('edit-mode');
  document.querySelector('.cam-wrap')?.classList.add('editing');
  els.sheet?.classList.add('editing'); // Add editing class to sheet for proper z-index
  
  // Hide Adjust button, show Apply and Cancel buttons
  if (els.btnAdjust) {
    els.btnAdjust.hidden = true;
    els.btnAdjust.style.display = 'none';
  }
  if (els.btnApply) {
    els.btnApply.removeAttribute('hidden'); // Remove hidden attribute first
    els.btnApply.style.display = 'inline-block';
    console.log('✅ Apply button shown');
  }
  if (els.btnCancel) {
    els.btnCancel.removeAttribute('hidden'); // Remove hidden attribute first
    els.btnCancel.style.display = 'inline-block';
    console.log('✅ Cancel button shown');
  }
  
  // Make sheet completely transparent in edit mode - only keep buttons visible
  if (els.sheet) {
    els.sheet.style.background = 'transparent';
    els.sheet.style.pointerEvents = 'none'; // Allow clicking through sheet to camera
  }
  
  // Hide all preview content
  if (els.preview) {
    els.preview.style.display = 'none';
  }
  if (els.emptyPreview) {
    els.emptyPreview.style.display = 'none';
  }
  
  // Hide filters, OCR, and OCR button during edit
  if (els.filterMenu?.parentElement) {
    els.filterMenu.parentElement.style.display = 'none';
  }
  if (els.optionsMenu?.parentElement) {
    els.optionsMenu.parentElement.style.display = 'none';
  }
  if (els.ocrText) {
    els.ocrText.classList.remove('visible');
    els.ocrText.style.display = 'none';
  }
  if (els.btnOcr) {
    els.btnOcr.hidden = true;
  }
  
  // Full-screen black dimmer backdrop
  if (els.backdrop) {
    els.backdrop.hidden = false;
    els.backdrop.style.opacity = '1';
    els.backdrop.style.background = 'rgba(0, 0, 0, 0.7)'; // Darker full-screen dimmer
    els.backdrop.style.pointerEvents = 'none'; // Allow clicking through to camera
    els.backdrop.style.zIndex = '16'; // Above sheet, below overlay and buttons
  }
  
  // Hide non-edit action buttons
  if (els.btnRetake) {
    els.btnRetake.hidden = true;
    els.btnRetake.style.display = 'none';
  }
  if (els.btnSave) {
    els.btnSave.hidden = true;
    els.btnSave.style.display = 'none';
  }
  
  // Make actions container remain interactive (keep absolute positioning inside fixed parent)
  const actionsDiv = document.querySelector('.sheet .actions');
  if (actionsDiv) {
    actionsDiv.style.display = 'flex';
    actionsDiv.style.visibility = 'visible';
    actionsDiv.style.pointerEvents = 'auto'; // Keep buttons clickable
    actionsDiv.style.zIndex = '20'; // Above all other elements
  }
  
  // Show helpful callout with instructions
  if (els.callout && els.calloutText) {
    els.callout.hidden = false;
    els.callout.classList.add('edit-hint');
    els.calloutText.textContent = '✏️ Drag corners or edges to adjust document';
  }
  
  // Redraw overlay in edit mode
  drawOverlay(els.overlay, editQuad, 0, true, activeCorner, visibleVideoBounds, activeEdge);
  
  // Start animation loop for edit mode to show pulsing handles
  function editModeLoop() {
    if (!editMode || !editQuad) return;
    drawOverlay(els.overlay, editQuad, 0, true, activeCorner, visibleVideoBounds, activeEdge);
    requestAnimationFrame(editModeLoop);
  }
  requestAnimationFrame(editModeLoop);
  
  els.status.textContent = 'Edit mode: Drag corners or edges to adjust';
}

function exitEditMode(apply = false) {
  editMode = false;
  isDragging = false;
  isDraggingEdge = false;
  activeCorner = -1;
  activeEdge = -1;
  edgeDragStart = null;
  
  // Hide frozen frame and restore live camera
  if (els.editFrame) {
    els.editFrame.style.display = 'none';
  }
  if (els.cam) {
    els.cam.style.opacity = ''; // Restore live camera feed
  }
  
  // Update UI
  els.overlay.style.pointerEvents = 'none';
  els.overlay.classList.remove('edit-mode');
  document.querySelector('.cam-wrap')?.classList.remove('editing');
  els.sheet?.classList.remove('editing'); // Remove editing class from sheet
  
  // Show Adjust button (if we have a valid quad), hide Apply and Cancel buttons
  if (els.btnAdjust) {
    els.btnAdjust.hidden = !originalQuad;
    els.btnAdjust.style.display = originalQuad ? '' : 'none';
  }
  if (els.btnApply) {
    els.btnApply.hidden = true;
    els.btnApply.style.display = 'none';
  }
  if (els.btnCancel) {
    els.btnCancel.hidden = true;
    els.btnCancel.style.display = 'none';
  }
  
  // Hide edit mode callout
  if (els.callout) {
    els.callout.classList.remove('edit-hint');
    els.callout.hidden = true;
  }
  
  // Restore preview and UI elements
  if (els.sheet) {
    els.sheet.style.background = '';
    els.sheet.style.pointerEvents = '';
  }
  
  if (els.preview) {
    els.preview.style.display = '';
  }
  if (els.emptyPreview) {
    els.emptyPreview.style.display = '';
  }
  if (els.filterMenu?.parentElement) {
    els.filterMenu.parentElement.style.display = '';
  }
  if (els.optionsMenu?.parentElement) {
    els.optionsMenu.parentElement.style.display = '';
  }
  if (els.ocrText) {
    els.ocrText.style.display = '';
  }
  if (els.btnOcr) {
    els.btnOcr.hidden = false;
  }
  if (els.backdrop) {
    els.backdrop.style.opacity = '';
    els.backdrop.style.background = '';
    els.backdrop.style.pointerEvents = '';
    els.backdrop.style.zIndex = '';
  }
  
  // Restore action buttons
  if (els.btnRetake) {
    els.btnRetake.hidden = false;
    els.btnRetake.style.display = '';
  }
  if (els.btnSave) {
    els.btnSave.hidden = false;
    els.btnSave.style.display = '';
  }
  
  // Reset actions container
  const actionsDiv = document.querySelector('.sheet .actions');
  if (actionsDiv) {
    actionsDiv.style.display = '';
    actionsDiv.style.visibility = '';
    actionsDiv.style.pointerEvents = '';
    actionsDiv.style.zIndex = '';
  }
  
  if (apply && editQuad) {
    // Convert edited overlay quad back to video coordinates
    const visibleRect = getVisibleVideoRect(els.cam, els.overlay);
    if (visibleRect) {
      const adjustedQuad = editQuad.map(p => ({
        x: (p.x - visibleRect.offsetX) / visibleRect.scaleX,
        y: (p.y - visibleRect.offsetY) / visibleRect.scaleY
      }));
      
      // Re-crop with adjusted quad
      originalQuad = adjustedQuad;
      els.status.textContent = 'Applying changes...';
      captureWithQuad(adjustedQuad);
    }
  } else {
    els.status.textContent = 'Edit cancelled';
  }
  
  editQuad = null;
  visibleVideoBounds = null; // Clear cached bounds
  detectorRunning = true; // Resume detection
  requestAnimationFrame(loop);
}

function updateOverlayDimensions() {
  // Recalculate overlay canvas dimensions accounting for device pixel ratio
  const rect = els.overlay.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  
  // Only update if dimensions actually changed to prevent unnecessary canvas resets
  const newWidth = rect.width * dpr;
  const newHeight = rect.height * dpr;
  
  if (els.overlay.width !== newWidth || els.overlay.height !== newHeight) {
    els.overlay.width = newWidth;
    els.overlay.height = newHeight;
    els.overlay.style.width = rect.width + 'px';
    els.overlay.style.height = rect.height + 'px';
  }
}

// Handle pointer events for corner and edge dragging
function handlePointerStart(e) {
  if (!editMode || !editQuad) return;
  
  e.preventDefault();
  e.stopPropagation();
  
  const rect = els.overlay.getBoundingClientRect();
  const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
  const y = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
  
  // First, check for corners (priority over edges)
  const cornerThreshold = e.touches ? 80 : 60;
  activeCorner = findNearestCorner(editQuad, x, y, cornerThreshold);
  
  if (activeCorner >= 0) {
    // Corner detected - drag corner
    isDragging = true;
    isDraggingEdge = false;
    activeEdge = -1;
    els.overlay.classList.add('dragging-corner');
    els.overlay.classList.remove('dragging-edge');
    drawOverlay(els.overlay, editQuad, 0, true, activeCorner, visibleVideoBounds, -1);
    const cornerNames = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
    els.status.textContent = `Adjusting ${cornerNames[activeCorner]} corner`;
  } else {
    // No corner detected, check for edges
    const edgeThreshold = e.touches ? 40 : 30;
    activeEdge = findNearestEdge(editQuad, x, y, edgeThreshold);
    
    if (activeEdge >= 0) {
      // Edge detected - drag edge
      isDragging = false;
      isDraggingEdge = true;
      activeCorner = -1;
      edgeDragStart = { x, y };
      els.overlay.classList.add('dragging-edge');
      els.overlay.classList.remove('dragging-corner');
      drawOverlay(els.overlay, editQuad, 0, true, -1, visibleVideoBounds, activeEdge);
      const edgeNames = ['top edge', 'right edge', 'bottom edge', 'left edge'];
      els.status.textContent = `Adjusting ${edgeNames[activeEdge]}`;
    }
  }
}

function handlePointerMove(e) {
  if (!editMode || !editQuad) return;
  
  const rect = els.overlay.getBoundingClientRect();
  const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
  const y = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
  
  // Update cursor if hovering (mouse only, not dragging)
  if (!isDragging && !isDraggingEdge && !e.touches) {
    const nearCorner = findNearestCorner(editQuad, x, y, 60);
    if (nearCorner >= 0) {
      els.overlay.style.cursor = 'grab';
    } else {
      const nearEdge = findNearestEdge(editQuad, x, y, 30);
      els.overlay.style.cursor = nearEdge >= 0 ? 'move' : 'default';
    }
  }
  
  // Handle corner dragging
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
    } else {
      editQuad[activeCorner] = {
        x: Math.max(margin, Math.min(rect.width - margin, x)),
        y: Math.max(margin, Math.min(rect.height - margin, y))
      };
    }
    
    drawOverlay(els.overlay, editQuad, 0, true, activeCorner, visibleVideoBounds, -1);
  }
  
  // Handle edge dragging
  if (isDraggingEdge && activeEdge >= 0 && edgeDragStart) {
    e.preventDefault();
    e.stopPropagation();
    
    // Calculate drag delta
    const dx = x - edgeDragStart.x;
    const dy = y - edgeDragStart.y;
    
    // Get the two corners of this edge
    const c1Index = activeEdge;
    const c2Index = (activeEdge + 1) % 4;
    
    // Move both corners by the same delta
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
      } else {
        return {
          x: Math.max(margin, Math.min(rect.width - margin, newX)),
          y: Math.max(margin, Math.min(rect.height - margin, newY))
        };
      }
    });
    
    // Apply new positions
    editQuad[c1Index] = newCorners[0];
    editQuad[c2Index] = newCorners[1];
    
    // Update drag start for next frame
    edgeDragStart = { x, y };
    
    drawOverlay(els.overlay, editQuad, 0, true, -1, visibleVideoBounds, activeEdge);
  }
}

function handlePointerEnd(e) {
  if (!editMode || !editQuad) return;
  
  if (isDragging || isDraggingEdge) {
    e.preventDefault();
    e.stopPropagation();
  }
  
  const wasActive = isDragging || isDraggingEdge;
  
  isDragging = false;
  isDraggingEdge = false;
  activeCorner = -1;
  activeEdge = -1;
  edgeDragStart = null;
  
  // Remove dragging classes
  els.overlay.classList.remove('dragging-corner');
  els.overlay.classList.remove('dragging-edge');
  
  if (editQuad) {
    drawOverlay(els.overlay, editQuad, 0, true, -1, visibleVideoBounds, -1);
    if (wasActive) {
      els.status.textContent = 'Drag corners or edges to adjust, then tap Apply';
    }
  }
  
  els.overlay.style.cursor = 'default';
}

// ------------ Wire & Boot ------------
function wire(){
  els.btnCapture.addEventListener('click', ()=>{
    const q = smoothQuad ? smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })) : lastQuad;
    captureWithQuad(q);
  });
  els.btnRetake.addEventListener('click', ()=>{
    // Exit edit mode first if active
    if(editMode) {
      exitEditMode(false);
    }
    // Keep preview sheet visible but show empty state
    // els.sheet.hidden = true; // Changed: keep it visible
    // if(els.backdrop) els.backdrop.hidden = true; // Changed: keep backdrop
    // Clear the cropped canvas
    croppedCanvas = null;
    originalQuad = null;
    
    // Clear stored original frame for edit mode
    originalFrameCanvas = null;
    
    // Clear and hide OCR text
    if(els.ocrText) {
      els.ocrText.value = '';
      els.ocrText.classList.remove('visible');
    }
    
    // Show empty preview message again
    if(els.emptyPreview) els.emptyPreview.classList.remove('hidden');
    
    // Remove fullscreen mode to show split view
    if(els.sheet) els.sheet.classList.remove('fullscreen');
    
    // Clear the preview canvas
    if(els.preview) {
      const ctx = els.preview.getContext('2d');
      ctx.clearRect(0, 0, els.preview.width, els.preview.height);
    }
    
    // Resume detector if not already running
    if(!detectorRunning) {
      detectorRunning = true;
      requestAnimationFrame(loop);
    }
    els.status.textContent = 'Ready to capture';
  });
  els.btnSave.addEventListener('click', saveJpg);
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnFocus?.addEventListener('click', toggleFocusMode);
  els.btnAuto.addEventListener('click', ()=>{
    autoMode = !autoMode;
    els.btnAuto.classList.toggle('primary', autoMode);
    els.status.textContent = autoMode ? 'Auto-capture: On' : 'Auto-capture: Off';
  });
  els.btnOcr?.addEventListener('click', runOcr);

  // Filter dropdown toggle
  els.btnFilter?.addEventListener('click', (e)=>{
    e.stopPropagation();
    const isHidden = els.filterMenu.hidden;
    // Close options menu when opening filter menu
    if(isHidden && els.optionsMenu) {
      els.optionsMenu.hidden = true;
      if(els.btnOptions) els.btnOptions.textContent = 'Options ▾';
    }
    els.filterMenu.hidden = !isHidden;
    // Update arrow in button text
    const currentFilter = filterMode === 'original' ? 'Original' : filterMode === 'gray' ? 'Whiteboard' : 'B&W';
    els.btnFilter.textContent = `Filter: ${currentFilter} ${isHidden ? '▴' : '▾'}`;
  });

  // Filter selection
  els.fOriginal?.addEventListener('click', ()=>{ setFilter('original'); els.filterMenu.hidden = true; });
  els.fGray?.addEventListener('click', ()=>{ setFilter('gray'); els.filterMenu.hidden = true; });
  els.fBinarize?.addEventListener('click', ()=>{ setFilter('binary'); els.filterMenu.hidden = true; });

  // Close filter dropdown when clicking outside
  document.addEventListener('click', (e)=>{
    if(els.filterMenu && !els.filterMenu.hidden && 
       !els.filterMenu.contains(e.target) && 
       e.target !== els.btnFilter){
      els.filterMenu.hidden = true;
      const currentFilter = filterMode === 'original' ? 'Original' : filterMode === 'gray' ? 'Whiteboard' : 'B&W';
      els.btnFilter.textContent = `Filter: ${currentFilter} ▾`;
    }
  });

  // Options dropdown toggle
  els.btnOptions?.addEventListener('click', (e)=>{
    e.stopPropagation();
    const isHidden = els.optionsMenu.hidden;
    // Close filter menu when opening options menu
    if(isHidden && els.filterMenu) {
      els.filterMenu.hidden = true;
      const currentFilter = filterMode === 'original' ? 'Original' : filterMode === 'gray' ? 'Whiteboard' : 'B&W';
      if(els.btnFilter) els.btnFilter.textContent = `Filter: ${currentFilter} ▾`;
    }
    els.optionsMenu.hidden = !isHidden;
    if(!isHidden){
      els.btnOptions.textContent = 'Options ▾';
    } else {
      els.btnOptions.textContent = 'Options ▴';
    }
  });

  // Close dropdown when clicking outside
  document.addEventListener('click', (e)=>{
    if(els.optionsMenu && !els.optionsMenu.hidden && 
       !els.optionsMenu.contains(e.target) && 
       e.target !== els.btnOptions){
      els.optionsMenu.hidden = true;
      els.btnOptions.textContent = 'Options ▾';
    }
  });

  // Keep dropdown open when clicking checkboxes
  els.optionsMenu?.addEventListener('click', (e)=>{
    if(e.target.tagName !== 'INPUT'){
      e.stopPropagation();
    }
  });
  
  // Corner adjustment buttons
  if (els.btnAdjust) {
    els.btnAdjust.addEventListener('click', enterEditMode);
    console.log('✅ Edit button event listener attached');
  }
  if (els.btnApply) {
    els.btnApply.addEventListener('click', ()=>{
      console.log('✅ Apply button clicked');
      exitEditMode(true);
    });
    console.log('✅ Apply button event listener attached');
  }
  if (els.btnCancel) {
    els.btnCancel.addEventListener('click', ()=>{
      console.log('✅ Cancel button clicked');
      exitEditMode(false);
    });
    console.log('✅ Cancel button event listener attached');
  }

  // Touch/mouse events for corner dragging
  // Use pointer events (modern, unified API)
  els.overlay.addEventListener('pointerdown', handlePointerStart);
  els.overlay.addEventListener('pointermove', handlePointerMove);
  els.overlay.addEventListener('pointerup', handlePointerEnd);
  els.overlay.addEventListener('pointercancel', handlePointerEnd);
  
  // Fallback to touch events for older browsers
  els.overlay.addEventListener('touchstart', handlePointerStart, { passive: false });
  els.overlay.addEventListener('touchmove', handlePointerMove, { passive: false });
  els.overlay.addEventListener('touchend', handlePointerEnd, { passive: false });
  els.overlay.addEventListener('touchcancel', handlePointerEnd, { passive: false });

  // Keep overlay aligned on resize/orientation change with debouncing
  window.addEventListener('resize', ()=>{
    clearTimeout(resizeDebounceTimer);
    resizeDebounceTimer = setTimeout(() => {
      updateOverlayDimensions();
      
      // If in edit mode, recalculate edit quad positions and visible bounds
      if (editMode && editQuad && originalQuad) {
        // Recalculate visible video bounds after resize
        visibleVideoBounds = getVisibleVideoRect(els.cam, els.overlay);
        
        // Recalculate quad positions with new dimensions
        editQuad = videoToOverlayPoints(originalQuad, els.cam, els.overlay);
        
        // Re-clamp corners to new visible bounds
        if (visibleVideoBounds) {
          const margin = 10;
          editQuad = editQuad.map(p => ({
            x: Math.max(visibleVideoBounds.offsetX + margin, 
                        Math.min(visibleVideoBounds.offsetX + visibleVideoBounds.width - margin, p.x)),
            y: Math.max(visibleVideoBounds.offsetY + margin, 
                        Math.min(visibleVideoBounds.offsetY + visibleVideoBounds.height - margin, p.y))
          }));
        }
        
        drawOverlay(els.overlay, editQuad, 0, true, activeCorner, visibleVideoBounds, activeEdge);
      } else {
        const q = smoothQuad ? smoothQuad.map(p=>({ x:p.x*detScale.sx, y:p.y*detScale.sy })) : null;
        if (q) {
          const overlayQ = videoToOverlayPoints(q, els.cam, els.overlay);
          drawOverlay(els.overlay, overlayQ, stableCount, false, -1, null, -1);
        }
      }
    }, 150); // Debounce by 150ms
  });
  
  // Handle orientation change separately for iOS
  window.addEventListener('orientationchange', () => {
    setTimeout(() => {
      updateOverlayDimensions();
      if (editMode && editQuad && originalQuad) {
        // Recalculate visible video bounds after orientation change
        visibleVideoBounds = getVisibleVideoRect(els.cam, els.overlay);
        
        // Recalculate quad positions
        editQuad = videoToOverlayPoints(originalQuad, els.cam, els.overlay);
        
        // Re-clamp corners to new visible bounds
        if (visibleVideoBounds) {
          const margin = 10;
          editQuad = editQuad.map(p => ({
            x: Math.max(visibleVideoBounds.offsetX + margin, 
                        Math.min(visibleVideoBounds.offsetX + visibleVideoBounds.width - margin, p.x)),
            y: Math.max(visibleVideoBounds.offsetY + margin, 
                        Math.min(visibleVideoBounds.offsetY + visibleVideoBounds.height - margin, p.y))
          }));
        }
        
        drawOverlay(els.overlay, editQuad, 0, true, activeCorner, visibleVideoBounds, activeEdge);
      }
    }, 300); // iOS needs a bit more delay
  });
}

function boot(){
  // Show loader state
  setLibStatus('Loading OpenCV…');
  
  // Ensure preview sheet is hidden on initialization
  if(els.sheet) els.sheet.hidden = true;
  if(els.backdrop) els.backdrop.hidden = true;
  
  // Ensure dropdown menus are hidden on initialization
  if(els.filterMenu) els.filterMenu.hidden = true;
  if(els.optionsMenu) els.optionsMenu.hidden = true;

  // Poll for OpenCV readiness
  const cvReady = new Promise(res=>{
    if(window.cv && cv.getBuildInformation) return res();
    const t = setInterval(()=>{
      if(window.cv && cv.getBuildInformation){
        clearInterval(t); res();
      }
    }, 50);
  });

  // Start camera - on iOS, this might need user interaction
  let cameraInitialized = false;
  const camReady = initCamera()
    .then(()=> { 
      cameraInitialized = true;
      setLibStatus('Camera ready — finishing OpenCV…');
    })
    .catch((err)=> { 
      console.error('Camera initialization failed:', err);
      setLibStatus('Camera access failed');
      // On iOS, if camera fails initially, provide a retry mechanism
      if(isIOS && !cameraInitialized) {
        els.status.textContent = 'Tap Capture to enable camera';
      }
    });

  Promise.all([cvReady, camReady]).then(async ()=>{
    setLibStatus('Initializing…');
    
    // Initialize overlay dimensions
    updateOverlayDimensions();
    
    // Ensure overlay is non-interactive initially
    els.overlay.style.pointerEvents = 'none';

    // Only start detector if camera initialized successfully
    if(cameraInitialized) {
      detectorRunning = true;
      requestAnimationFrame(loop);
    } else if(isIOS) {
      // On iOS, set up a one-time click handler to retry camera init
      const retryCameraInit = async () => {
        try {
          await initCamera();
          cameraInitialized = true;
          detectorRunning = true;
          requestAnimationFrame(loop);
          els.status.textContent = 'Camera ready';
          // Remove the retry handler
          els.btnCapture.removeEventListener('click', retryCameraInit);
        } catch(err) {
          console.error('Camera retry failed:', err);
          els.status.textContent = 'Camera access denied';
        }
      };
      // Add retry handler to capture button (will be removed after first successful init)
      els.btnCapture.addEventListener('click', retryCameraInit, { once: false });
    }

    try{
      // Warm up OCR silently
      tWorker = await Tesseract.createWorker('eng', 1);
      await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' });
      if(cameraInitialized) {
        els.status.textContent = 'Camera & OCR ready';
      }
    }catch{/* ignore */}

    // All set — hide the loader
    hideLib();
  });

  setFilter('gray'); // Default to grayscale
  wire();
}

document.addEventListener('DOMContentLoaded', boot);
