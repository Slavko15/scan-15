(() => {
  // =========================
  // Config
  // =========================
  const OPENCV_CDN = "https://docs.opencv.org/4.x/"; // serves opencv.js + opencv.wasm
  const VIDEO_W = 1920;               // request high-res preview
  const VIDEO_H = 1080;
  const PROCESS_EVERY_MS = 90;        // detection loop throttle
  const DOWNSCALE = 0.75;             // detect on 75% size (speed vs accuracy)
  const MIN_DOC_AREA_RATIO = 0.08;    // minimum area ratio vs detection canvas
  const MIN_RECT_FILL_RATIO = 0.65;   // contour should almost fill its bounding rect
  const MIN_DOC_BRIGHTNESS = 150;     // require bright interior (white-ish paper)
  const USE_A4_OUTPUT = true;         // true = warp to fixed A4 size; false = auto from quad
  const A4 = { w: 2480, h: 3508 };    // ~300 DPI A4
  const AUTO_SCALE = 1.5;             // upscale factor if not using A4
  const MAX_LONG_SIDE = 3508;         // clamp long side for auto mode

  // =========================
  // UI (vanilla, embedded)
  // =========================
  const root = document.getElementById('scanner-root') || document.body;
  root.innerHTML = `
    <div class="scan-ui">
      <div class="scan-bar">
        <button id="btnStart" class="scan-btn">Start camera</button>
        <button id="btnScan" class="scan-btn" disabled>Capture (High-Res)</button>
        <button id="btnTorch" class="scan-btn" disabled>Toggle torch</button>
        <select id="fmt" class="scan-select" title="Download format">
          <option value="jpeg">JPEG (q=0.92)</option>
          <option value="png">PNG</option>
        </select>
        <button id="btnDownload" class="scan-btn" disabled>Download</button>
        <button id="btnStop" class="scan-btn" disabled>Stop</button>
        <span id="status" class="scan-status">opencv: loading…</span>
      </div>

      <div class="scan-wrap">
        <div class="scan-card">
          <div class="scan-head">Camera (live)</div>
          <div class="scan-body"><video id="video" playsinline muted></video></div>
          <div class="scan-hint"><span class="scan-callout">Tip:</span> Fill the frame. Hold steady. Look for the yellow border.</div>
        </div>
        <div class="scan-card">
          <div class="scan-head">Detection view</div>
          <div class="scan-body">
            <div class="detect-stage">
              <canvas id="view"></canvas>
              <svg
                id="detectOverlay"
                class="detect-overlay"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <polygon id="detectPolygon" class="detect-shape" points=""></polygon>
                <g class="detect-corners">
                  <circle data-detect-point="0" r="1.8"></circle>
                  <circle data-detect-point="1" r="1.8"></circle>
                  <circle data-detect-point="2" r="1.8"></circle>
                  <circle data-detect-point="3" r="1.8"></circle>
                </g>
              </svg>
            </div>
          </div>
        </div>
        <div class="scan-card">
          <div class="scan-head">Binary edges</div>
          <div class="scan-body"><canvas id="binary"></canvas></div>
        </div>
        <div class="scan-card">
          <div class="scan-head">Result (high-res crop)</div>
          <div class="scan-body"><canvas id="result"></canvas></div>
        </div>
      </div>
    </div>
  `;

  const toastContainer = document.createElement('div');
  toastContainer.id = 'toast-container';
  toastContainer.className = 'toast-container';
  document.body.appendChild(toastContainer);

  function showToast(message, type = 'info') {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `toast-message ${type}`;
    toast.textContent = message;
    toastContainer.appendChild(toast);
    if (toastContainer.children.length > 4) {
      toastContainer.firstElementChild?.remove();
    }
    requestAnimationFrame(() => toast.classList.add('visible'));
    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 300);
    }, 2500);
  }

  function formatPercent(value) {
    return `${(value * 100).toFixed(1)}%`;
  }

  function formatDetectionDiagnostics(diag) {
    if (!diag) return '';
    const parts = [];
    if (diag.sawQuad === false) parts.push('✗ quad');
    else if (diag.sawQuad) parts.push('✓ quad');
    if (Number.isFinite(diag.areaRatio)) {
      parts.push(`${diag.areaPass ? '✓' : '✗'} area ${formatPercent(diag.areaRatio)}/${formatPercent(MIN_DOC_AREA_RATIO)}`);
    }
    if (Number.isFinite(diag.fillRatio)) {
      parts.push(`${diag.fillPass ? '✓' : '✗'} fill ${formatPercent(diag.fillRatio)}/${formatPercent(MIN_RECT_FILL_RATIO)}`);
    }
    if (Number.isFinite(diag.brightness)) {
      parts.push(`${diag.brightnessPass ? '✓' : '✗'} bright ${Math.round(diag.brightness)}/${MIN_DOC_BRIGHTNESS}`);
    }
    return parts.filter(Boolean).join(', ');
  }

  // Refs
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
    detectOverlay: document.getElementById('detectOverlay'),
    detectPolygon: document.getElementById('detectPolygon'),
    detectPoints: Array.from(document.querySelectorAll('[data-detect-point]'))
  };
  const vCtx = els.view.getContext('2d', { willReadFrequently:true });
  const bCtx = els.binary.getContext('2d', { willReadFrequently:true });
  const rCtx = els.result.getContext('2d', { willReadFrequently:true });

  // State
  let stream = null, track = null, torchOn = false, timer = null;
  let bestQuad = null, lastWarpOK = false;
  let lastDetectDiagnostics = null;

  function updateDetectionOverlay(points) {
    const overlay = els.detectOverlay;
    const polygon = els.detectPolygon;
    const pointEls = els.detectPoints;
    if (!overlay || !polygon || !pointEls?.length) return;

    if (!points || points.length !== 4) {
      overlay.classList.remove('visible');
      polygon.setAttribute('points', '');
      pointEls.forEach(pt => {
        pt.setAttribute('cx', '0');
        pt.setAttribute('cy', '0');
      });
      return;
    }

    const W = els.view.width || els.view.offsetWidth || 1;
    const H = els.view.height || els.view.offsetHeight || 1;
    const coords = points
      .map(({ x, y }) => `${((x / W) * 100).toFixed(2)},${((y / H) * 100).toFixed(2)}`)
      .join(' ');
    polygon.setAttribute('points', coords);
    pointEls.forEach((pt, idx) => {
      const target = points[idx] ?? points[0];
      pt.setAttribute('cx', ((target.x / W) * 100).toFixed(2));
      pt.setAttribute('cy', ((target.y / H) * 100).toFixed(2));
    });
    overlay.classList.add('visible');
  }

  // =========================
  // OpenCV loader
  // =========================
  function loadOpenCV() {
    return new Promise((resolve, reject) => {
      if (window.cv && cv.getBuildInformation) return resolve();
      window.Module = {
        locateFile: (path) => path.endsWith('.wasm') ? OPENCV_CDN + path : path,
        onRuntimeInitialized() { resolve(); }
      };
      const s = document.createElement('script');
      s.src = OPENCV_CDN + 'opencv.js';
      s.async = true;
      s.onerror = () => reject(new Error('Failed to load OpenCV.js'));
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
      video: { facingMode: 'environment', width: { ideal: VIDEO_W }, height: { ideal: VIDEO_H } }
    };
    stream = await navigator.mediaDevices.getUserMedia(constraints);
    els.video.srcObject = stream;
    track = stream.getVideoTracks()[0];
    await els.video.play();

    const vw = els.video.videoWidth || VIDEO_W;
    const vh = els.video.videoHeight || VIDEO_H;
    [els.view, els.binary, els.result].forEach(c => { c.width = vw; c.height = vh; });

    const caps = track?.getCapabilities?.() ?? {};
    els.btnTorch.disabled = !caps.torch;

    timer = setInterval(processFrame, PROCESS_EVERY_MS);
  }

  function stopCamera() {
    if (timer) { clearInterval(timer); timer = null; }
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; track = null; }
    updateDetectionOverlay(null);
    bestQuad = null;
    lastWarpOK = false;
    lastDetectDiagnostics = null;
  }

  async function toggleTorch() {
    if (!track?.applyConstraints) {
      showToast('Torch control unavailable on this device', 'error');
      return;
    }
    torchOn = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      showToast(`Torch ${torchOn ? 'enabled' : 'disabled'}`, 'info');
    }
    catch(e) {
      torchOn = !torchOn;
      console.warn('Torch not supported/failure:', e);
      showToast('Failed to toggle torch', 'error');
    }
  }

  // Optional: true sensor still (Chrome/Android)
  async function captureFullSensorFrame() {
    if (track && 'ImageCapture' in window) {
      try {
        const ic = new ImageCapture(track);
        const blob = await ic.takePhoto();
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height);
      } catch { /* fallback to video frame */ }
    }
    // Fallback to current video frame (full preview res)
    const W = els.video.videoWidth, H = els.video.videoHeight;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    c.getContext('2d', { willReadFrequently:true }).drawImage(els.video, 0, 0, W, H);
    return c.getContext('2d').getImageData(0, 0, W, H);
  }

  // =========================
  // Vision pipeline (detect small, warp big)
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
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3,3));
    try {
      const imgData = vCtx.getImageData(0, 0, W, H);
      src.data.set(imgData.data);
      cv.resize(src, small, new cv.Size(dw, dh), 0, 0, cv.INTER_AREA);
      cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, blur, new cv.Size(5,5), 0);
      cv.Canny(blur, edges, 75, 200, 3, false);
      cv.dilate(edges, edges, kernel);

      // Binary edges preview
      const edgesRGBA = new cv.Mat();
      cv.cvtColor(edges, edgesRGBA, cv.COLOR_GRAY2RGBA);
      const bImg = new ImageData(new Uint8ClampedArray(edgesRGBA.data), dw, dh);
      const off = document.createElement('canvas'); off.width = dw; off.height = dh;
      off.getContext('2d').putImageData(bImg, 0, 0);
      bCtx.clearRect(0,0,W,H); bCtx.drawImage(off, 0, 0, W, H);
      edgesRGBA.delete();

      // Find biggest 4-pt contour
      const contours = new cv.MatVector(), hierarchy = new cv.Mat();
      cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      let best = null, bestScore = 0;
      let bestDiagCandidate = null;
      let sawQuad = false;
      const debugMetrics = {
        bestAreaRatio: 0,
        bestFillRatio: 0,
        bestBrightness: 0,
        areaPass: false,
        fillPass: false,
        brightnessPass: false
      };
      for (let i=0;i<contours.size();i++) {
        const cnt = contours.get(i);
        const peri = cv.arcLength(cnt, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        let keepApprox = false;
        if (approx.rows === 4) {
          sawQuad = true;
          const area = cv.contourArea(approx);
          const areaRatio = area / (dw * dh);
          debugMetrics.bestAreaRatio = Math.max(debugMetrics.bestAreaRatio, areaRatio);
          if (areaRatio >= MIN_DOC_AREA_RATIO) {
            debugMetrics.areaPass = true;
            const rect = cv.boundingRect(approx);
            const rectArea = rect.width * rect.height;
            const fillRatio = rectArea ? area / rectArea : 0;
            debugMetrics.bestFillRatio = Math.max(debugMetrics.bestFillRatio, fillRatio);
            if (fillRatio >= MIN_RECT_FILL_RATIO) {
              debugMetrics.fillPass = true;
              const mask = cv.Mat.zeros(dh, dw, cv.CV_8UC1);
              const pts = new cv.MatVector();
              pts.push_back(approx);
              cv.drawContours(mask, pts, 0, new cv.Scalar(255), -1);
              const mean = cv.mean(gray, mask)[0];
              mask.delete();
              pts.delete();
              debugMetrics.bestBrightness = Math.max(debugMetrics.bestBrightness, mean);
              if (mean >= MIN_DOC_BRIGHTNESS) debugMetrics.brightnessPass = true;
              const brightnessScore = Math.max(0, (mean - MIN_DOC_BRIGHTNESS) / (255 - MIN_DOC_BRIGHTNESS));
              if (brightnessScore > 0) {
                const score = area * fillRatio * brightnessScore;
                if (score > bestScore) {
                  if (best) best.delete();
                  best = approx;
                  bestScore = score;
                  keepApprox = true;
                  bestDiagCandidate = {
                    areaRatio,
                    fillRatio,
                    brightness: mean,
                    areaPass: true,
                    fillPass: true,
                    brightnessPass: true,
                    sawQuad: true
                  };
                }
              }
            }
          }
        }
        if (!keepApprox) approx.delete();
        cnt.delete();
      }
      hierarchy.delete(); contours.delete();

      if (best) {
        lastDetectDiagnostics = bestDiagCandidate ?? {
          areaRatio: debugMetrics.bestAreaRatio,
          fillRatio: debugMetrics.bestFillRatio,
          brightness: debugMetrics.bestBrightness,
          areaPass: true,
          fillPass: true,
          brightnessPass: true,
          sawQuad: true
        };
      } else {
        lastDetectDiagnostics = {
          areaRatio: debugMetrics.bestAreaRatio,
          fillRatio: debugMetrics.bestFillRatio,
          brightness: debugMetrics.bestBrightness,
          areaPass: debugMetrics.areaPass,
          fillPass: debugMetrics.fillPass,
          brightnessPass: debugMetrics.brightnessPass,
          sawQuad: sawQuad ? true : false
        };
      }

      vCtx.lineWidth = 3; vCtx.strokeStyle = 'rgba(255,221,0,0.95)';
      if (best) {
        const scaleX = W/dw, scaleY = H/dh;
        const pts = [];
        for (let r=0;r<4;r++){ const x = best.intPtr(r,0)[0]*scaleX; const y = best.intPtr(r,0)[1]*scaleY; pts.push({x,y}); }
        best.delete();
        const ordered = orderQuad(pts);
        bestQuad = ordered;
        updateDetectionOverlay(ordered);

        vCtx.beginPath();
        vCtx.moveTo(ordered[0].x, ordered[0].y);
        for (let i=1;i<4;i++) vCtx.lineTo(ordered[i].x, ordered[i].y);
        vCtx.closePath(); vCtx.stroke();

        lastWarpOK = true; // we have a valid quad for capture
      } else {
        bestQuad = null; lastWarpOK = false;
        updateDetectionOverlay(null);
      }

      src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete(); kernel.delete();
    } catch (e) {
      try { src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete(); kernel.delete(); } catch {}
      console.error(e);
      updateDetectionOverlay(null);
      bestQuad = null;
      lastWarpOK = false;
      lastDetectDiagnostics = null;
    }
  }

  function orderQuad(pts) {
    const sum = pts.map(p=>p.x+p.y), diff = pts.map(p=>p.x-p.y);
    const tl = pts[sum.indexOf(Math.min(...sum))];
    const br = pts[sum.indexOf(Math.max(...sum))];
    const tr = pts[diff.indexOf(Math.max(...diff))];
    const bl = pts[diff.indexOf(Math.min(...diff))];
    return [tl,tr,br,bl];
  }

  async function captureAndCrop() {
    if (!bestQuad) {
      const baseMessage = 'No document detected — hold steady.';
      flashStatus(baseMessage);
      const debugDetails = formatDetectionDiagnostics(lastDetectDiagnostics);
      showToast(debugDetails ? `${baseMessage} (${debugDetails})` : baseMessage, 'error');
      return;
    }

    // 1) Capture the highest-res frame we can get (sensor still if possible)
    const frame = await captureFullSensorFrame();
    const W = frame.width, H = frame.height;

    // 2) Scale detected quad (from preview view) to full-res frame
    const scaleX = W / els.view.width;
    const scaleY = H / els.view.height;
    const quadHi = bestQuad.map(p => ({ x: p.x * scaleX, y: p.y * scaleY }));

    // 3) Decide output size (A4 fixed or auto from quad)
    let targetW, targetH;
    if (USE_A4_OUTPUT) {
      targetW = A4.w; targetH = A4.h;
    } else {
      const widthTop = Math.hypot(quadHi[1].x - quadHi[0].x, quadHi[1].y - quadHi[0].y);
      const widthBottom = Math.hypot(quadHi[2].x - quadHi[3].x, quadHi[2].y - quadHi[3].y);
      const heightLeft = Math.hypot(quadHi[3].x - quadHi[0].x, quadHi[3].y - quadHi[0].y);
      const heightRight = Math.hypot(quadHi[2].x - quadHi[1].x, quadHi[2].y - quadHi[1].y);
      const baseW = Math.max(widthTop, widthBottom);
      const baseH = Math.max(heightLeft, heightRight);
      let long = Math.max(baseW, baseH) * AUTO_SCALE;
      if (long > MAX_LONG_SIDE) long = MAX_LONG_SIDE;
      const aspect = baseW / baseH;
      if (aspect >= 1) { targetW = Math.round(long); targetH = Math.round(long / aspect); }
      else { targetH = Math.round(long); targetW = Math.round(long * aspect); }
    }

    // 4) Warp from full-res frame
    const src = new cv.Mat(H, W, cv.CV_8UC4);
    src.data.set(frame.data);

    const srcPts = cv.matFromArray(4,1,cv.CV_32FC2, new Float32Array([
      quadHi[0].x, quadHi[0].y,  quadHi[1].x, quadHi[1].y,
      quadHi[2].x, quadHi[2].y,  quadHi[3].x, quadHi[3].y
    ]));
    const dstPts = cv.matFromArray(4,1,cv.CV_32FC2, new Float32Array([
      0,0,  targetW-1,0,  targetW-1,targetH-1,  0,targetH-1
    ]));

    const M = cv.getPerspectiveTransform(srcPts, dstPts);
    const srcRGB = new cv.Mat(), warped = new cv.Mat();
    cv.cvtColor(src, srcRGB, cv.COLOR_RGBA2RGB);
    cv.warpPerspective(srcRGB, warped, M, new cv.Size(targetW, targetH), cv.INTER_CUBIC, cv.BORDER_REPLICATE);

    // 5) Enhance (Y channel equalization)
    const enhanced = enhanceY(warped);

    // 6) Paint to result canvas at target size
    els.result.width = targetW; els.result.height = targetH;
    const outRGBA = new cv.Mat();
    cv.cvtColor(enhanced, outRGBA, cv.COLOR_RGB2RGBA);
    const img = new ImageData(new Uint8ClampedArray(outRGBA.data), targetW, targetH);
    rCtx.putImageData(img, 0, 0);

    outRGBA.delete(); enhanced.delete(); warped.delete(); srcRGB.delete();
    M.delete(); srcPts.delete(); dstPts.delete(); src.delete();

    els.btnDownload.disabled = true; // will enable after small timeout (iOS canvas quirk)
    setTimeout(()=> els.btnDownload.disabled = false, 120);
    flashStatus('Captured at high-res ✓');
    showToast('Capture complete', 'success');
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
    const fmt = els.fmt.value; // 'jpeg' or 'png'
    showToast(`Preparing ${fmt.toUpperCase()} download`, 'info');
    if (fmt === 'png') {
      els.result.toBlob((blob) => saveBlob(blob, `scan_${Date.now()}.png`), 'image/png', 1);
    } else {
      els.result.toBlob((blob) => saveBlob(blob, `scan_${Date.now()}.jpg`), 'image/jpeg', 0.92);
    }
  }
  function saveBlob(blob, filename){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Download started', 'success');
  }

  // =========================
  // Helpers & wiring
  // =========================
  function setButtons(running){
    els.btnStart.disabled = running;
    els.btnStop.disabled = !running;
    els.btnScan.disabled = !running || !lastWarpOK;
    // btnDownload toggled after capture
  }
  function flashStatus(text){ els.status.textContent = text; setTimeout(()=> els.status.textContent='Ready', 1200); }

  (async function init(){
    try { await loadOpenCV(); els.status.textContent = 'opencv: ready'; setButtons(false); showToast('OpenCV ready', 'success'); }
    catch(e){ els.status.textContent = 'opencv: failed to load'; console.error(e); showToast('Failed to load OpenCV', 'error'); }
  })();

  els.btnStart.addEventListener('click', async ()=>{
    try { await startCamera(); setButtons(true); els.status.textContent='Camera: on'; showToast('Camera started', 'success'); }
    catch(e){ els.status.textContent='Camera: failed'; console.error(e); showToast('Camera failed to start', 'error'); }
  });
  els.btnStop.addEventListener('click', ()=>{ stopCamera(); setButtons(false); els.status.textContent='Camera: off'; showToast('Camera stopped', 'info'); });
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnScan.addEventListener('click', captureAndCrop);
  els.btnDownload.addEventListener('click', downloadResult);

  // optional API for console
  window.DocScannerHiRes = {
    start: ()=>els.btnStart.click(),
    stop: ()=>els.btnStop.click(),
    capture: ()=>els.btnScan.click(),
    torch: toggleTorch
  };
})();
