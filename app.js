// =========================
// Config
// =========================
const VIDEO_W = 1920;
const VIDEO_H = 1080;
const PROCESS_EVERY_MS = 160;
const DOWNSCALE = 0.75;

// Receipt export profile
const RECEIPT_MODE = true;
const OUTPUT_WIDTH = 1240;
const MAX_OUTPUT_HEIGHT = 6000;
const PAD = 40;

// Smoothing & stability
const QUAD_SMOOTH = 0.35;         // EMA
const STABLE_EPS = 3.0;           // px on preview
const STABLE_FRAMES = 10;
const MIN_SCORE_FOR_CAPTURE = 0.55;

// Aspect + small object controls
const MIN_AR = 1.2;
const MAX_AR = 6.0;
const MIN_AREA_RATIO = 0.004;     // 0.4% of preview area
const USE_FALLBACK_BIN = true;    // Adaptive threshold fallback when Canny weak
const DETECT_SCALE_WHEN_SMALL = 0.9;

// =========================
// DOM
// =========================
const els = {
  video: document.getElementById('video'),
  view: document.getElementById('view'),
  binary: document.getElementById('binary'),
  result: document.getElementById('result'),
  btnStart: document.getElementById('btnStart'),
  btnStop: document.getElementById('btnStop'),
  btnTorch: document.getElementById('btnTorch'),
  btnScan: document.getElementById('btnScan'),
  btnDownload: document.getElementById('btnDownload'),
  fmt: document.getElementById('fmt'),
  status: document.getElementById('status'),
  stableBar: document.getElementById('stableBar'),
  scoreLabel: document.getElementById('scoreLabel'),
};
const vCtx = els.view.getContext('2d', { willReadFrequently: true });
const bCtx = els.binary.getContext('2d', { willReadFrequently: true });
const rCtx = els.result.getContext('2d', { willReadFrequently: true });

// =========================
// State
// =========================
let stream=null, track=null, timer=null;
let bestQuad=null, qSmooth=null, lastWarpOK=false;
let prevQuad=null, stableCount=0, lastScore=0, autoCapturing=false;

// =========================
// Boot (wait for OpenCV)
// =========================
els.status.textContent = 'opencv: ready';
setButtons(false);

// =========================
// Camera
// =========================
els.btnStart.addEventListener('click', startCamera);
els.btnStop.addEventListener('click', ()=>{ stopCamera(); setButtons(false); resetStability(); });
els.btnTorch.addEventListener('click', toggleTorch);
els.btnScan.addEventListener('click', ()=>{ if(!autoCapturing){ autoCapturing=true; captureAndCrop().finally(()=>autoCapturing=false); }});
els.btnDownload.addEventListener('click', downloadResult);

async function startCamera() {
  stopCamera();
  const constraints = {
    audio: false,
    video: { facingMode: 'environment', width: { ideal: VIDEO_W }, height: { ideal: VIDEO_H } }
  };
  stream = await navigator.mediaDevices.getUserMedia(constraints);
  track = stream.getVideoTracks()[0];
  els.video.srcObject = stream;
  await els.video.play();

  const vw = els.video.videoWidth || VIDEO_W;
  const vh = els.video.videoHeight || VIDEO_H;
  [els.view, els.binary, els.result].forEach(c => { c.width = vw; c.height = vh; });

  const caps = track?.getCapabilities?.() ?? {};
  els.btnTorch.disabled = !caps.torch;

  resetStability();
  setButtons(true);
  els.status.textContent = 'Camera: on';
  timer = setInterval(processFrame, PROCESS_EVERY_MS);
}

function stopCamera() {
  if (timer) { clearInterval(timer); timer = null; }
  if (stream) { stream.getTracks().forEach(t=>t.stop()); stream = null; track = null; }
  els.status.textContent = 'Camera: off';
}
async function toggleTorch() {
  if (!track?.applyConstraints) return;
  try {
    await track.applyConstraints({ advanced: [{ torch: !(track._torchOn) }] });
    track._torchOn = !track._torchOn;
  } catch(e){ console.warn('Torch unsupported/failure', e); }
}
async function captureFullSensorFrame() {
  if (track && 'ImageCapture' in window) {
    try {
      const ic = new ImageCapture(track);
      const blob = await ic.takePhoto();
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas'); c.width=bmp.width; c.height=bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp,0,0);
      return ctx.getImageData(0,0,c.width,c.height);
    } catch {}
  }
  const W = els.video.videoWidth, H = els.video.videoHeight;
  const c = document.createElement('canvas'); c.width=W; c.height=H;
  c.getContext('2d', { willReadFrequently:true }).drawImage(els.video,0,0,W,H);
  return c.getContext('2d').getImageData(0,0,W,H);
}

// =========================
// Detection loop
// =========================
function processFrame() {
  if (!cv || !els.video.videoWidth) return;

  const W = els.view.width, H = els.view.height;
  vCtx.drawImage(els.video, 0, 0, W, H);

  // dynamic detect scale if we keep missing
  let scale = lastWarpOK ? DOWNSCALE : DETECT_SCALE_WHEN_SMALL;
  const dw = Math.max(160, Math.floor(W * scale));
  const dh = Math.max(160, Math.floor(H * scale));

  const src = new cv.Mat(H, W, cv.CV_8UC4);
  const small = new cv.Mat(dh, dw, cv.CV_8UC4);
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const edges = new cv.Mat();
  let fallbackMat = null;

  try {
    const img = vCtx.getImageData(0,0,W,H);
    src.data.set(img.data);
    cv.resize(src, small, new cv.Size(dw, dh), 0,0, cv.INTER_AREA);
    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);

    // --- Pre-normalize for dark backgrounds ---
    cv.GaussianBlur(gray, blur, new cv.Size(5,5), 0);
    // boost contrast a bit
    cv.convertScaleAbs(blur, blur, 1.35, -8);
    // equalize histogram
    cv.equalizeHist(blur, blur);

    // --- Adaptive Canny ---
    const med = cv.mean(blur)[0];
    const lower = Math.max(0, 0.66*med);
    const upper = Math.min(255, 1.33*med);
    cv.Canny(blur, edges, lower, upper, 3, false);

    // stronger close
    let kClose = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7,7));
    cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kClose);
    kClose.delete();

    // fallback if too sparse
    let binForContours = edges;
    if (USE_FALLBACK_BIN) {
      const nonZero = cv.countNonZero(edges);
      if (nonZero < (dw*dh*0.0015)) {
        fallbackMat = new cv.Mat();
        cv.adaptiveThreshold(blur, fallbackMat, 255,
          cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 10);
        cv.bitwise_not(fallbackMat, fallbackMat);
        const k2 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5,5));
        cv.morphologyEx(fallbackMat, fallbackMat, cv.MORPH_CLOSE, k2);
        k2.delete();
        binForContours = fallbackMat;
      }
    }

    // preview binary
    const edgesRGBA = new cv.Mat();
    cv.cvtColor(binForContours, edgesRGBA, cv.COLOR_GRAY2RGBA);
    const bImg = new ImageData(new Uint8ClampedArray(edgesRGBA.data), dw, dh);
    const off = document.createElement('canvas'); off.width=dw; off.height=dh;
    off.getContext('2d').putImageData(bImg,0,0);
    bCtx.clearRect(0,0,W,H); bCtx.drawImage(off, 0, 0, W, H);
    edgesRGBA.delete();

    // contours → best quad
    const contours = new cv.MatVector(), hierarchy = new cv.Mat();
    cv.findContours(binForContours, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    let best=null, bestScore=-1;

    for (let i=0;i<contours.size();i++){
      const cnt = contours.get(i);
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.02 * peri, true);

      if (approx.rows === 4) {
        const scaleX = W/dw, scaleY = H/dh;
        let pts = [];
        for (let r=0;r<4;r++){
          pts.push({ x: approx.intPtr(r,0)[0]*scaleX, y: approx.intPtr(r,0)[1]*scaleY });
        }
        let ordered = orderQuad(pts);

        // reject too small
        const area = polygonArea(ordered);
        if (area / (W*H) < MIN_AREA_RATIO) { approx.delete(); cnt.delete(); continue; }

        // refine with cornerSubPix on small gray
        const ptsSmall = new cv.Mat(4,1,cv.CV_32FC2);
        for (let r=0;r<4;r++){
          ptsSmall.data32F[r*2]   = ordered[r].x/scaleX;
          ptsSmall.data32F[r*2+1] = ordered[r].y/scaleY;
        }
        const term = new cv.TermCriteria(cv.TermCriteria_EPS|cv.TermCriteria_MAX_ITER, 20, 0.01);
        cv.cornerSubPix(blur, ptsSmall, new cv.Size(7,7), new cv.Size(-1,-1), term);
        ordered = Array.from({length:4}, (_,r)=>({
          x: ptsSmall.data32F[r*2]*scaleX,
          y: ptsSmall.data32F[r*2+1]*scaleY
        }));
        ptsSmall.delete();

        // aspect guard
        const ar = rectAspect(ordered);
        if (RECEIPT_MODE && (ar<MIN_AR || ar>MAX_AR)) { approx.delete(); cnt.delete(); continue; }

        const score = quadScore(ordered, W, H);
        if (score > bestScore) { bestScore = score; best = ordered; }
      }
      approx.delete(); cnt.delete();
    }
    hierarchy.delete(); contours.delete();

    // draw / smooth / stability
    vCtx.lineWidth = 3; vCtx.strokeStyle = 'rgba(255,221,0,0.95)';
    els.scoreLabel.textContent = (bestScore>=0? `score: ${bestScore.toFixed(2)}` : '');

    if (best) {
      if (!qSmooth) qSmooth = best.map(p=>({...p}));
      else {
        for (let i=0;i<4;i++){
          qSmooth[i].x = qSmooth[i].x*(1-QUAD_SMOOTH) + best[i].x*QUAD_SMOOTH;
          qSmooth[i].y = qSmooth[i].y*(1-QUAD_SMOOTH) + best[i].y*QUAD_SMOOTH;
        }
      }
      bestQuad = qSmooth; lastWarpOK = true;

      const jump = quadMaxDelta(bestQuad, prevQuad);
      if (isFinite(jump) && jump < STABLE_EPS && bestScore >= MIN_SCORE_FOR_CAPTURE) {
        stableCount = Math.min(STABLE_FRAMES, stableCount+1);
      } else { stableCount = 0; }
    } else {
      bestQuad=null; lastWarpOK=false; stableCount=0; els.scoreLabel.textContent='';
    }

    // draw outline if we have one
    if (bestQuad) {
      vCtx.beginPath();
      vCtx.moveTo(bestQuad[0].x, bestQuad[0].y);
      for (let i=1;i<4;i++) vCtx.lineTo(bestQuad[i].x, bestQuad[i].y);
      vCtx.closePath(); vCtx.stroke();
    }

    updateStableBar(stableCount);
    prevQuad = bestQuad ? bestQuad.map(p=>({...p})) : null;

    // auto capture
    if (!autoCapturing && stableCount >= STABLE_FRAMES) {
      autoCapturing = true;
      captureAndCrop().finally(()=>{ autoCapturing=false; resetStability(); });
    }

  } catch (e) {
    console.error(e);
  } finally {
    try { src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete(); if (fallbackMat) fallbackMat.delete(); } catch {}
  }
}

// =========================
// Capture & export
// =========================
async function captureAndCrop() {
  if (!bestQuad) { flash('No document detected'); return; }

  const frame = await captureFullSensorFrame();
  const W = frame.width, H = frame.height;

  const scaleX = W / els.view.width;
  const scaleY = H / els.view.height;
  const q = bestQuad.map(p=>({ x:p.x*scaleX, y:p.y*scaleY }));

  let targetW = OUTPUT_WIDTH;
  const wt = dist(q[0], q[1]), wb = dist(q[3], q[2]);
  const hl = dist(q[0], q[3]), hr = dist(q[1], q[2]);
  const estW = Math.max(wt, wb), estH = Math.max(hl, hr);
  let targetH = Math.min(Math.round(OUTPUT_WIDTH * Math.max(1.0, estH/Math.max(1,estW))), MAX_OUTPUT_HEIGHT);

  const src = new cv.Mat(H,W,cv.CV_8UC4); src.data.set(frame.data);
  const srcRGB = new cv.Mat(), warped = new cv.Mat();
  cv.cvtColor(src, srcRGB, cv.COLOR_RGBA2RGB);

  const srcPts = cv.matFromArray(4,1,cv.CV_32FC2, new Float32Array([
    q[0].x,q[0].y, q[1].x,q[1].y, q[2].x,q[2].y, q[3].x,q[3].y
  ]));
  const dstPts = cv.matFromArray(4,1,cv.CV_32FC2, new Float32Array([
    0,0, targetW-1,0, targetW-1,targetH-1, 0,targetH-1
  ]));
  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  cv.warpPerspective(srcRGB, warped, M, new cv.Size(targetW,targetH), cv.INTER_CUBIC, cv.BORDER_REPLICATE);

  // Enhance (Y equalization)
  let enhanced = enhanceY(warped);

  // Portrait normalize
  if (enhanced.cols > enhanced.rows) {
    const rot = new cv.Mat();
    cv.rotate(enhanced, rot, cv.ROTATE_90_COUNTERCLOCKWISE);
    enhanced.delete(); enhanced = rot;
    [targetW, targetH] = [targetH, targetW];
  }

  // White padded canvas
  const sized = new cv.Mat();
  cv.resize(enhanced, sized, new cv.Size(targetW,targetH), 0,0, cv.INTER_CUBIC);

  const canvasW = targetW + PAD*2, canvasH = targetH + PAD*2;
  els.result.width = canvasW; els.result.height = canvasH;
  const white = new cv.Mat(canvasH, canvasW, cv.CV_8UC3, new cv.Scalar(255,255,255));
  const roi = white.roi(new cv.Rect(PAD, PAD, targetW, targetH));
  sized.copyTo(roi);

  const outRGBA = new cv.Mat();
  cv.cvtColor(white, outRGBA, cv.COLOR_RGB2RGBA);
  const img = new ImageData(new Uint8ClampedArray(outRGBA.data), canvasW, canvasH);
  rCtx.putImageData(img, 0, 0);

  outRGBA.delete(); white.delete(); sized.delete(); enhanced.delete();
  warped.delete(); srcRGB.delete(); M.delete(); srcPts.delete(); dstPts.delete(); src.delete();

  els.btnDownload.disabled = true;
  setTimeout(()=> els.btnDownload.disabled = false, 120);
  flash('Captured ✓');
}

// =========================
// Enhancement
// =========================
function enhanceY(srcRGB){
  const ycrcb = new cv.Mat(), chans = new cv.MatVector(), merged = new cv.Mat();
  const y = new cv.Mat(), cr = new cv.Mat(), cb = new cv.Mat();
  try {
    cv.cvtColor(srcRGB, ycrcb, cv.COLOR_RGB2YCrCb);
    cv.split(ycrcb, chans);
    y.create(srcRGB.rows, srcRGB.cols, cv.CV_8UC1);
    cr.create(srcRGB.rows, srcRGB.cols, cv.CV_8UC1);
    cb.create(srcRGB.rows, srcRGB.cols, cv.CV_8UC1);
    y.data.set(chans.get(0).data); cr.data.set(chans.get(1).data); cb.data.set(chans.get(2).data);
    cv.equalizeHist(y, y);
    const vec = new cv.MatVector(); vec.push_back(y); vec.push_back(cr); vec.push_back(cb);
    cv.merge(vec, merged); vec.delete();
    const out = new cv.Mat(); cv.cvtColor(merged, out, cv.COLOR_YCrCb2RGB); return out;
  } finally { ycrcb.delete(); chans.delete(); merged.delete(); y.delete(); cr.delete(); cb.delete(); }
}

// =========================
// Download
// =========================
function downloadResult() {
  const fmt = els.fmt.value;
  if (fmt === 'png') {
    els.result.toBlob((b)=>saveBlob(b, `receipt_${Date.now()}.png`), 'image/png', 1);
  } else {
    els.result.toBlob((b)=>saveBlob(b, `receipt_${Date.now()}.jpg`), 'image/jpeg', 0.92);
  }
}
function saveBlob(b, name){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// =========================
/* Utilities */
// =========================
function orderQuad(pts){
  const sum = pts.map(p=>p.x+p.y), diff = pts.map(p=>p.x-p.y);
  const tl = pts[sum.indexOf(Math.min(...sum))];
  const br = pts[sum.indexOf(Math.max(...sum))];
  const tr = pts[diff.indexOf(Math.max(...diff))];
  const bl = pts[diff.indexOf(Math.min(...diff))];
  return [tl,tr,br,bl];
}
function rectAspect(q){
  const wTop = dist(q[0], q[1]), wBot = dist(q[3], q[2]);
  const hL = dist(q[0], q[3]), hR = dist(q[1], q[2]);
  return Math.max(hL,hR) / Math.max(1, Math.max(wTop,wBot));
}
function polygonArea(q){
  return Math.abs(
    q[0].x*q[1].y - q[1].x*q[0].y +
    q[1].x*q[2].y - q[2].x*q[1].y +
    q[2].x*q[3].y - q[3].x*q[2].y +
    q[3].x*q[0].y - q[0].x*q[3].y
  ) / 2;
}
function angle(a,b,c){
  const abx=a.x-b.x, aby=a.y-b.y, cbx=c.x-b.x, cby=c.y-b.y;
  const dot = abx*cbx + aby*cby;
  const nab = Math.hypot(abx,aby), ncb = Math.hypot(cbx,cby);
  const cos = Math.max(-1, Math.min(1, dot/(nab*ncb+1e-6)));
  return Math.acos(cos);
}
function rightAngleScore(q){
  const toDeg = r=>r*180/Math.PI, tgt=90;
  const a0 = Math.abs(toDeg(angle(q[3],q[0],q[1]))-tgt);
  const a1 = Math.abs(toDeg(angle(q[0],q[1],q[2]))-tgt);
  const a2 = Math.abs(toDeg(angle(q[1],q[2],q[3]))-tgt);
  const a3 = Math.abs(toDeg(angle(q[2],q[3],q[0]))-tgt);
  const avg = (a0+a1+a2+a3)/4;
  return Math.max(0, 1 - avg/30);
}
function isConvex(q){
  const s = (p,q,r)=> (q.x-p.x)*(r.y-p.y) - (q.y-p.y)*(r.x-p.x);
  const z1=s(q[0],q[1],q[2]), z2=s(q[1],q[2],q[3]), z3=s(q[2],q[3],q[0]), z4=s(q[3],q[0],q[1]);
  const hasNeg=(z1<0)||(z2<0)||(z3<0)||(z4<0), hasPos=(z1>0)||(z2>0)||(z3>0)||(z4>0);
  return !(hasNeg && hasPos);
}
function quadScore(q, W, H){
  const areaRatio = Math.min(1, polygonArea(q)/(W*H*0.95));
  const ang = rightAngleScore(q);
  const conv = isConvex(q) ? 1 : 0;
  const ar = rectAspect(q);
  const arFit = RECEIPT_MODE ? (ar>=MIN_AR && ar<=MAX_AR ? 1 : 0.4) : 1;
  return 0.45*areaRatio + 0.35*ang + 0.15*arFit + 0.05*conv;
}
function quadMaxDelta(a,b){
  if (!a || !b) return Infinity;
  let d=0; for (let i=0;i<4;i++) d = Math.max(d, dist(a[i],b[i])); return d;
}
function dist(p,q){ return Math.hypot(p.x-q.x, p.y-q.y); }

function setButtons(run){
  els.btnStart.disabled = run;
  els.btnStop.disabled = !run;
  els.btnScan.disabled = !run || !lastWarpOK;
}
function updateStableBar(fr){
  const pct = Math.max(0, Math.min(1, fr/STABLE_FRAMES));
  els.stableBar.style.width = (pct*100) + '%';
}
function resetStability(){
  stableCount = 0; prevQuad = null; updateStableBar(0);
}
function flash(t){ els.status.textContent = t; setTimeout(()=> els.status.textContent = 'Ready', 1200); }

function waitForOpenCV() {
  return new Promise((res, rej) => {
    const start = performance.now();
    (function check(){
      if (window.cv && cv.getBuildInformation) return res();
      if (performance.now() - start > 15000) return rej(new Error('OpenCV load timeout'));
      requestAnimationFrame(check);
    })();
  });
}
