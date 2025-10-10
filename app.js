(() => {
  // =========================
  // Config
  // =========================
  const OPENCV_CDN = "https://docs.opencv.org/4.x/";

  // Camera / loop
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
  const QUAD_SMOOTH = 0.35;      // EMA for corners
  const STABLE_EPS = 3.0;        // px (on preview canvas) per corner
  const STABLE_FRAMES = 10;      // frames needed to auto-capture
  const MIN_SCORE_FOR_CAPTURE = 0.55; // only auto-capture if quad score high

  // Aspect filter (receipt-ish)
  const MIN_AR = 1.2;
  const MAX_AR = 6.0;

  const els = {
    video: document.getElementById('video'),
    view: document.getElementById('view'),
    result: document.getElementById('result'),
    binary: document.getElementById('binary'),
    btnStart: document.getElementById('btnStart'),
    btnTorch: document.getElementById('btnTorch'),
    btnScan: document.getElementById('btnScan'),
    btnDownload: document.getElementById('btnDownload'),
    btnStop: document.getElementById('btnStop'),
    status: document.getElementById('status'),
    fmt: document.getElementById('fmt'),
    stableBar: document.getElementById('stableBar'),
    scoreLabel: document.getElementById('scoreLabel')
  };
  const vCtx = els.view.getContext('2d', { willReadFrequently:true });
  const bCtx = els.binary.getContext('2d', { willReadFrequently:true });
  const rCtx = els.result.getContext('2d', { willReadFrequently:true });

  // State
  let stream=null, track=null, torchOn=false, timer=null;
  let bestQuad=null, qSmooth=null, lastWarpOK=false;
  let prevQuad=null, stableCount=0, lastScore=0;
  let autoCapturing=false;

  // =========================
  // OpenCV loader
  // =========================
  function loadOpenCV() {
    return new Promise((resolve, reject) => {
      if (window.cv && cv.getBuildInformation) return resolve();
      window.Module = {
        locateFile: (path) => path.endsWith(".wasm") ? OPENCV_CDN + path : path,
        onRuntimeInitialized: resolve
      };
      const s = document.createElement("script");
      s.src = OPENCV_CDN + "opencv.js";
      s.async = true;
      s.onerror = () => reject(new Error("Failed to load OpenCV.js"));
      document.head.appendChild(s);
    });
  }

  // =========================
  // Camera
  // =========================
  async function startCamera() {
    stopCamera();
    const constraints = {
      audio: false,
      video: { facingMode:'environment', width:{ideal:VIDEO_W}, height:{ideal:VIDEO_H} }
    };
    stream = await navigator.mediaDevices.getUserMedia(constraints);
    els.video.srcObject = stream;
    track = stream.getVideoTracks()[0];
    await els.video.play();

    const vw = els.video.videoWidth || VIDEO_W;
    const vh = els.video.videoHeight || VIDEO_H;
    [els.view, els.binary, els.result].forEach(c=>{c.width=vw;c.height=vh});

    // Torch availability
    const caps = track?.getCapabilities?.() ?? {};
    els.btnTorch.disabled = !caps.torch;

    resetStability();
    timer = setInterval(processFrame, PROCESS_EVERY_MS);
  }
  function stopCamera() {
    if (timer) { clearInterval(timer); timer=null; }
    if (stream) { stream.getTracks().forEach(t=>t.stop()); stream=null; track=null; }
  }
  async function toggleTorch() {
    if (!track?.applyConstraints) return;
    torchOn = !torchOn;
    try { await track.applyConstraints({ advanced:[{ torch:torchOn }] }); }
    catch(e){ torchOn=!torchOn; console.warn('Torch unsupported/failure', e); }
  }
  async function captureFullSensorFrame() {
    if (track && 'ImageCapture' in window) {
      try {
        const ic = new ImageCapture(track);
        const blob = await ic.takePhoto();
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas'); c.width=bmp.width; c.height=bmp.height;
        const ctx = c.getContext('2d', { willReadFrequently:true });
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
  // CV helpers
  // =========================
  function orderQuad(pts){
    const sum = pts.map(p=>p.x+p.y), diff=pts.map(p=>p.x-p.y);
    const tl = pts[sum.indexOf(Math.min(...sum))];
    const br = pts[sum.indexOf(Math.max(...sum))];
    const tr = pts[diff.indexOf(Math.max(...diff))];
    const bl = pts[diff.indexOf(Math.min(...diff))];
    return [tl,tr,br,bl];
  }
  function angle(a,b,c){
    // angle at b (in radians) formed by points a-b-c
    const abx=a.x-b.x, aby=a.y-b.y, cbx=c.x-b.x, cby=c.y-b.y;
    const dot = (abx*cbx+aby*cby);
    const nab = Math.hypot(abx,aby), ncb=Math.hypot(cbx,cby);
    const cos = Math.max(-1, Math.min(1, dot/(nab*ncb+1e-6)));
    return Math.acos(cos);
  }
  function rightAngleScore(quad){
    // ideal is 90° at each corner; score in [0,1]
    const deg = (r)=>r*180/Math.PI;
    const target = 90;
    const a0 = Math.abs(deg(angle(quad[3],quad[0],quad[1]))-target);
    const a1 = Math.abs(deg(angle(quad[0],quad[1],quad[2]))-target);
    const a2 = Math.abs(deg(angle(quad[1],quad[2],quad[3]))-target);
    const a3 = Math.abs(deg(angle(quad[2],quad[3],quad[0]))-target);
    const avg = (a0+a1+a2+a3)/4;
    return Math.max(0, 1 - avg/30); // 0 at ~30° avg error, tune as needed
  }
  function isConvex(quad){
    // cross product sign should be consistent
    const s = (p,q,r)=> (q.x-p.x)*(r.y-p.y) - (q.y-p.y)*(r.x-p.x);
    const z1 = s(quad[0],quad[1],quad[2]);
    const z2 = s(quad[1],quad[2],quad[3]);
    const z3 = s(quad[2],quad[3],quad[0]);
    const z4 = s(quad[3],quad[0],quad[1]);
    const hasNeg = (z1<0)||(z2<0)||(z3<0)||(z4<0);
    const hasPos = (z1>0)||(z2>0)||(z3>0)||(z4>0);
    return !(hasNeg && hasPos);
  }
  function aspect(quad){
    const wTop = Math.hypot(quad[1].x-quad[0].x, quad[1].y-quad[0].y);
    const wBot = Math.hypot(quad[2].x-quad[3].x, quad[2].y-quad[3].y);
    const hL   = Math.hypot(quad[3].x-quad[0].x, quad[3].y-quad[0].y);
    const hR   = Math.hypot(quad[2].x-quad[1].x, quad[2].y-quad[1].y);
    const W = Math.max(wTop,wBot), H = Math.max(hL,hR);
    return H/Math.max(1,W);
  }
  function quadScore(quad, frameW, frameH){
    // combine: area ratio, right angle, convexity(0/1), aspect fitness (for receipts)
    const mask = document.createElement('canvas');
    mask.width = frameW; mask.height = frameH;
    const ctx = mask.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let i=1;i<4;i++) ctx.lineTo(quad[i].x, quad[i].y);
    ctx.closePath(); ctx.fill();
    const filled = ctx.getImageData(0,0,1,1); // force rasterize
    // approximate area via polygon shoelace
    const area = Math.abs(
      quad[0].x*quad[1].y - quad[1].x*quad[0].y +
      quad[1].x*quad[2].y - quad[2].x*quad[1].y +
      quad[2].x*quad[3].y - quad[3].x*quad[2].y +
      quad[3].x*quad[0].y - quad[0].x*quad[3].y
    )/2;
    const areaRatio = Math.min(1, area/(frameW*frameH*0.95));
    const ang = rightAngleScore(quad);
    const conv = isConvex(quad) ? 1 : 0;
    const ar = aspect(quad);
    const arFit = RECEIPT_MODE ? (ar>=MIN_AR && ar<=MAX_AR ? 1 : 0.4) : 1;
    // weights
    return 0.45*areaRatio + 0.35*ang + 0.15*arFit + 0.05*conv;
  }
  function deltaQuad(a,b){
    if (!a||!b) return Infinity;
    let d=0;
    for (let i=0;i<4;i++) d = Math.max(d, Math.hypot(a[i].x-b[i].x, a[i].y-b[i].y));
    return d;
  }
  function resetStability(){
    stableCount=0; prevQuad=null; updateStableBar(0);
  }
  function updateStableBar(fr){
    const pct = Math.max(0, Math.min(1, fr/STABLE_FRAMES));
    els.stableBar.style.width = (pct*100) + '%';
  }

  // =========================
  // Detection loop
  // =========================
  function processFrame() {
    if (!cv || !els.video.videoWidth) return;
    const W = els.view.width, H = els.view.height;
    vCtx.drawImage(els.video, 0, 0, W, H);

    const dw = Math.max(160, Math.floor(W * DOWNSCALE));
    const dh = Math.max(160, Math.floor(H * DOWNSCALE));

    const src = new cv.Mat(H, W, cv.CV_8UC4);
    const small = new cv.Mat(dh, dw, cv.CV_8UC4);
    const gray = new cv.Mat();
    const blur = new cv.Mat();
    const edges = new cv.Mat();
    try {
      const imgData = vCtx.getImageData(0, 0, W, H);
      src.data.set(imgData.data);
      cv.resize(src, small, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);
      cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, blur, new cv.Size(5,5), 0);

      // --- Adaptive Canny thresholds based on median brightness ---
      const med = cv.mean(blur)[0];
      const lower = Math.max(0, 0.66 * med);
      const upper = Math.min(255, 1.33 * med);
      cv.Canny(blur, edges, lower, upper, 3, false);

      // --- Morphological close to join gaps ---
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5,5));
      cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kernel);
      kernel.delete();

      // Edges preview (scaled)
      const edgesRGBA = new cv.Mat();
      cv.cvtColor(edges, edgesRGBA, cv.COLOR_GRAY2RGBA);
      const bImg = new ImageData(new Uint8ClampedArray(edgesRGBA.data), dw, dh);
      const off = document.createElement('canvas'); off.width=dw; off.height=dh;
      off.getContext('2d').putImageData(bImg,0,0);
      bCtx.clearRect(0,0,W,H); bCtx.drawImage(off, 0, 0, W, H);
      edgesRGBA.delete();

      // Find best quad with scoring
      const contours = new cv.MatVector(), hierarchy = new cv.Mat();
      cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      let best=null, bestScore=-1;

      for (let i=0;i<contours.size();i++){
        const cnt = contours.get(i);
        const peri = cv.arcLength(cnt, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        if (approx.rows === 4) {
          // scale back to preview coords
          const scaleX = W/dw, scaleY = H/dh;
          const pts = [];
          for (let r=0;r<4;r++){
            pts.push({ x: approx.intPtr(r,0)[0]*scaleX, y: approx.intPtr(r,0)[1]*scaleY });
          }
          let ordered = orderQuad(pts);

          // refine corners with cornerSubPix on SMALL gray (better local precision)
          const ptsSmall = new cv.Mat(4,1,cv.CV_32FC2);
          for (let r=0;r<4;r++){
            ptsSmall.data32F[r*2]   = (ordered[r].x/scaleX);
            ptsSmall.data32F[r*2+1] = (ordered[r].y/scaleY);
          }
          const term = new cv.TermCriteria(cv.TermCriteria_EPS|cv.TermCriteria_MAX_ITER, 20, 0.01);
          cv.cornerSubPix(gray, ptsSmall, new cv.Size(7,7), new cv.Size(-1,-1), term);
          // back to preview coords
          ordered = Array.from({length:4}, (_,r)=>({
            x: ptsSmall.data32F[r*2]*scaleX,
            y: ptsSmall.data32F[r*2+1]*scaleY
          }));
          ptsSmall.delete();

          // aspect guard for receipts
          const ar = aspect(ordered);
          if (RECEIPT_MODE && (ar<MIN_AR || ar>MAX_AR)) { approx.delete(); cnt.delete(); continue; }

          const score = quadScore(ordered, W, H);
          if (score > bestScore) { bestScore = score; best = ordered; }
        }
        approx.delete(); cnt.delete();
      }
      hierarchy.delete(); contours.delete();

      // draw & smooth & stability
      vCtx.lineWidth = 3; vCtx.strokeStyle = 'rgba(255,221,0,0.95)';
      els.scoreLabel.textContent = (bestScore>=0? `score: ${bestScore.toFixed(2)}` : '');

      if (best) {
        // smooth corners
        if (!qSmooth) qSmooth = best.map(p=>({...p}));
        else {
          for (let i=0;i<4;i++){
            qSmooth[i].x = qSmooth[i].x*(1-QUAD_SMOOTH) + best[i].x*QUAD_SMOOTH;
            qSmooth[i].y = qSmooth[i].y*(1-QUAD_SMOOTH) + best[i].y*QUAD_SMOOTH;
          }
        }
        bestQuad = qSmooth; lastWarpOK = true;

        // stability check
        const jump = deltaQuad(bestQuad, prevQuad);
        if (isFinite(jump) && jump < STABLE_EPS && bestScore >= MIN_SCORE_FOR_CAPTURE) {
          stableCount = Math.min(STABLE_FRAMES, stableCount+1);
        } else {
          stableCount = 0;
        }
        updateStableBar(stableCount);
        prevQuad = bestQuad.map(p=>({...p}));
        lastScore = bestScore;

        // draw
        vCtx.beginPath();
        vCtx.moveTo(bestQuad[0].x, bestQuad[0].y);
        for (let i=1;i<4;i++) vCtx.lineTo(bestQuad[i].x, bestQuad[i].y);
        vCtx.closePath(); vCtx.stroke();

        // auto-capture
        if (!autoCapturing && stableCount >= STABLE_FRAMES) {
          autoCapturing = true;
          captureAndCrop().finally(()=> { autoCapturing=false; resetStability(); });
        }
      } else {
        bestQuad=null; lastWarpOK=false; resetStability(); els.scoreLabel.textContent='';
      }

      src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete();
    } catch (e) {
      try { src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete(); } catch {}
      console.error(e);
    }
  }

  // =========================
  // Capture & export
  // =========================
  async function captureAndCrop() {
    if (!bestQuad) { flashStatus("No document detected"); return; }

    const frame = await captureFullSensorFrame();
    const W = frame.width, H = frame.height;

    // Scale quad from preview to full-res
    const scaleX = W / els.view.width;
    const scaleY = H / els.view.height;
    const q = bestQuad.map(p=>({ x:p.x*scaleX, y:p.y*scaleY }));

    // Decide receipt target size
    let targetW = OUTPUT_WIDTH;
    const widthTop = Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y);
    const widthBot = Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y);
    const heightL  = Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y);
    const heightR  = Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y);
    const estW = Math.max(widthTop, widthBot);
    const estH = Math.max(heightL, heightR);
    let targetH = Math.min(Math.round(OUTPUT_WIDTH * Math.max(1.0, estH/Math.max(1,estW))), MAX_OUTPUT_HEIGHT);

    // Warp at target size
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

    // Enhance
    let enhanced = enhanceY(warped);

    // Portrait normalize
    if (enhanced.cols > enhanced.rows) {
      const rotated = new cv.Mat();
      cv.rotate(enhanced, rotated, cv.ROTATE_90_COUNTERCLOCKWISE);
      enhanced.delete(); enhanced = rotated;
      // swap dims
      const tmp = targetW; targetW = targetH; targetH = tmp;
    }

    // White padded canvas
    const sized = new cv.Mat();
    cv.resize(enhanced, sized, new cv.Size(targetW, targetH), 0,0, cv.INTER_CUBIC);

    const canvasW = targetW + PAD*2, canvasH = targetH + PAD*2;
    els.result.width = canvasW; els.result.height = canvasH;

    const white = new cv.Mat(canvasH, canvasW, cv.CV_8UC3, new cv.Scalar(255,255,255));
    const roi = white.roi(new cv.Rect(PAD,PAD,targetW,targetH));
    sized.copyTo(roi);

    const outRGBA = new cv.Mat();
    cv.cvtColor(white, outRGBA, cv.COLOR_RGB2RGBA);
    const img = new ImageData(new Uint8ClampedArray(outRGBA.data), canvasW, canvasH);
    rCtx.putImageData(img, 0, 0);

    outRGBA.delete(); white.delete(); sized.delete(); enhanced.delete();
    warped.delete(); srcRGB.delete(); M.delete(); srcPts.delete(); dstPts.delete(); src.delete();

    els.btnDownload.disabled = true;
    setTimeout(()=> els.btnDownload.disabled = false, 120);
    flashStatus("Captured ✓");
  }

  function enhanceY(srcRGB){
    const ycrcb = new cv.Mat(), channels = new cv.MatVector(), merged = new cv.Mat();
    const y = new cv.Mat(), cr = new cv.Mat(), cb = new cv.Mat();
    try {
      cv.cvtColor(srcRGB, ycrcb, cv.COLOR_RGB2YCrCb);
      cv.split(ycrcb, channels);
      y.create(srcRGB.rows, srcRGB.cols, cv.CV_8UC1);
      cr.create(srcRGB.rows, srcRGB.cols, cv.CV_8UC1);
      cb.create(srcRGB.rows, srcRGB.cols, cv.CV_8UC1);
      y.data.set(channels.get(0).data);
      cr.data.set(channels.get(1).data);
      cb.data.set(channels.get(2).data);
      cv.equalizeHist(y, y);
      const outVec = new cv.MatVector(); outVec.push_back(y); outVec.push_back(cr); outVec.push_back(cb);
      cv.merge(outVec, merged); outVec.delete();
      const out = new cv.Mat(); cv.cvtColor(merged, out, cv.COLOR_YCrCb2RGB);
      return out;
    } finally { ycrcb.delete(); channels.delete(); merged.delete(); y.delete(); cr.delete(); cb.delete(); }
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
  function saveBlob(blob, name){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // =========================
  // Wiring
  // =========================
  function setButtons(run){
    els.btnStart.disabled = run;
    els.btnStop.disabled = !run;
    els.btnScan.disabled = !run || !lastWarpOK;
  }
  function flashStatus(t){ els.status.textContent = t; setTimeout(()=> els.status.textContent='Ready', 1200); }

  (async function init(){
    try { await loadOpenCV(); els.status.textContent = 'opencv: ready'; setButtons(false); }
    catch(e){ els.status.textContent = 'opencv: failed to load'; console.error(e); }
  })();

  els.btnStart.addEventListener('click', async ()=>{
    try { await startCamera(); setButtons(true); els.status.textContent='Camera: on'; }
    catch(e){ els.status.textContent='Camera: failed'; console.error(e); }
  });
  els.btnStop.addEventListener('click', ()=>{ stopCamera(); setButtons(false); els.status.textContent='Camera: off'; resetStability(); });
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnScan.addEventListener('click', ()=>{ if (!autoCapturing){ autoCapturing=true; captureAndCrop().finally(()=> autoCapturing=false); }});
  els.btnDownload.addEventListener('click', downloadResult);
})();
</script>
