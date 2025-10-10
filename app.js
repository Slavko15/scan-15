(() => {
  // =========================
  // Config (tuned for receipts on iPhone Safari)
  // =========================
  const OPENCV_CDN = "https://docs.opencv.org/4.x/"; // opencv.js + opencv.wasm
  const VIDEO_W = 1920;               // request high-res camera
  const VIDEO_H = 1080;
  const PROCESS_EVERY_MS = 160;       // detection throttle
  const DOWNSCALE = 0.75;             // detect on 75% of preview (speed)
  const USE_A4_OUTPUT = false;        // we’ll use receipt mode below instead of A4
  const A4 = { w: 2480, h: 3508 };    // (kept for reference if you toggle)
  const AUTO_SCALE = 1.5;             // upscale factor if not A4/receipt
  const MAX_LONG_SIDE = 3508;

  // RECEIPT export profile (uniform output)
  const RECEIPT_MODE = true;          // <— main switch for “receipt style”
  const OUTPUT_WIDTH = 1240;          // px (≈ 4.1" @ 300 dpi)
  const MAX_OUTPUT_HEIGHT = 6000;     // cap extra-tall receipts
  const PAD = 40;                     // white border (px)

  // Quad smoothing
  const QUAD_SMOOTH = 0.35;           // 0..1 (higher = steadier, slower to react)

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
    fmt: document.getElementById('fmt')
  };
  const vCtx = els.view.getContext('2d', { willReadFrequently:true });
  const bCtx = els.binary.getContext('2d', { willReadFrequently:true });
  const rCtx = els.result.getContext('2d', { willReadFrequently:true });

  // State
  let stream = null, track = null, torchOn = false, timer = null;
  let bestQuad = null, lastWarpOK = false, qSmooth = null;

  // =========================
  // Load OpenCV (JS+WASM)
  // =========================
  function loadOpenCV() {
    return new Promise((resolve, reject) => {
      if (window.cv && cv.getBuildInformation) return resolve();
      window.Module = {
        locateFile: (path) => path.endsWith(".wasm") ? OPENCV_CDN + path : path,
        onRuntimeInitialized() { resolve(); }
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
  }

  async function toggleTorch() {
    if (!track?.applyConstraints) return;
    torchOn = !torchOn;
    try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); }
    catch(e) { torchOn = !torchOn; console.warn('Torch not supported/failure:', e); }
  }

  // Highest-res frame available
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
      } catch { /* fallback */ }
    }
    const W = els.video.videoWidth, H = els.video.videoHeight;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    c.getContext('2d', { willReadFrequently:true }).drawImage(els.video, 0, 0, W, H);
    return c.getContext('2d').getImageData(0, 0, W, H);
  }

  // =========================
  // Vision (detect small, warp big)
  // =========================
  function computeMedian(mat) {
    const hist = new Uint32Array(256);
    const data = mat.data;
    if (!data || !data.length) return 128;
    for (let i = 0; i < data.length; i++) hist[data[i]]++;
    const total = data.length;
    const half = total >> 1;
    let accum = 0;
    for (let i = 0; i < 256; i++) {
      accum += hist[i];
      if (accum >= half) return i;
    }
    return 128;
  }

  function matToPoints(mat) {
    const pts = [];
    for (let r = 0; r < mat.rows; r++) {
      const p = mat.intPtr(r, 0);
      pts.push({ x: p[0], y: p[1] });
    }
    return pts;
  }

  function quadSane(pts) {
    if (!pts || pts.length !== 4) return false;
    if (!pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
    if (segmentsIntersect(pts[0], pts[1], pts[2], pts[3])) return false;
    if (segmentsIntersect(pts[1], pts[2], pts[3], pts[0])) return false;
    const lengths = edgeLengths(pts);
    const minEdge = Math.min(...lengths);
    const maxEdge = Math.max(...lengths);
    if (minEdge < 2) return false;
    if (maxEdge / Math.max(minEdge, 1) > 8) return false;
    return true;
  }

  function segmentsIntersect(a, b, c, d) {
    const o1 = orientation(a, b, c);
    const o2 = orientation(a, b, d);
    const o3 = orientation(c, d, a);
    const o4 = orientation(c, d, b);

    if (o1 !== o2 && o3 !== o4) return true;
    if (o1 === 0 && onSegment(a, c, b)) return true;
    if (o2 === 0 && onSegment(a, d, b)) return true;
    if (o3 === 0 && onSegment(c, a, d)) return true;
    if (o4 === 0 && onSegment(c, b, d)) return true;
    return false;
  }

  function orientation(a, b, c) {
    const val = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(val) < 1e-6) return 0;
    return val > 0 ? 1 : -1;
  }

  function onSegment(a, b, c) {
    return (
      Math.min(a.x, c.x) <= b.x && b.x <= Math.max(a.x, c.x) &&
      Math.min(a.y, c.y) <= b.y && b.y <= Math.max(a.y, c.y)
    );
  }

  function edgeLengths(pts) {
    const lengths = [];
    for (let i = 0; i < pts.length; i++) {
      const j = (i + 1) % pts.length;
      lengths.push(Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y));
    }
    return lengths;
  }

  function scoreQuad(pts, area, dw, dh) {
    const areaNorm = area / (dw * dh);
    if (areaNorm < 0.015) return -Infinity;

    const minX = Math.min(...pts.map(p => p.x));
    const maxX = Math.max(...pts.map(p => p.x));
    const minY = Math.min(...pts.map(p => p.y));
    const maxY = Math.max(...pts.map(p => p.y));
    const boundingArea = Math.max((maxX - minX) * (maxY - minY), 1);
    const fillRatio = area / boundingArea;
    if (fillRatio < 0.55) return -Infinity;

    const widthTop = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const widthBot = Math.hypot(pts[2].x - pts[3].x, pts[2].y - pts[3].y);
    const heightL = Math.hypot(pts[3].x - pts[0].x, pts[3].y - pts[0].y);
    const heightR = Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y);
    const estW = Math.max(widthTop, widthBot);
    const estH = Math.max(heightL, heightR);
    const aspect = estH / Math.max(estW, 1);

    if (RECEIPT_MODE) {
      if (aspect < 1.1 || aspect > 6.5) return -Infinity;
    } else {
      if (aspect < 0.5 || aspect > 2.2) return -Infinity;
    }

    const diag1 = Math.hypot(pts[0].x - pts[2].x, pts[0].y - pts[2].y);
    const diag2 = Math.hypot(pts[1].x - pts[3].x, pts[1].y - pts[3].y);
    const diagScore = 1 - Math.min(Math.abs(diag1 - diag2) / Math.max(Math.max(diag1, diag2), 1), 1);
    if (diagScore < 0.35) return -Infinity;

    const angleScore = angleStrength(pts);

    let score = areaNorm * 1.2 + fillRatio + angleScore * 0.8 + diagScore * 0.5;
    if (RECEIPT_MODE) {
      const targetAspect = 2.8;
      const aspectScore = 1 - Math.min(Math.abs(aspect - targetAspect) / targetAspect, 1);
      score += aspectScore;
    } else {
      const targetAspect = 1.0;
      const aspectScore = 1 - Math.min(Math.abs(aspect - targetAspect) / (targetAspect + 0.5), 1);
      score += aspectScore * 0.6;
    }
    return score;
  }

  function angleStrength(pts) {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i + pts.length - 1) % pts.length];
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
      if (denom === 0) return 0;
      const cos = Math.abs((v1x * v2x + v1y * v2y) / denom);
      sum += 1 - Math.min(cos, 1);
    }
    return sum / pts.length;
  }

  function refineCorners(gray, pts) {
    let corners = null;
    try {
      const arr = new Float32Array(pts.length * 2);
      for (let i = 0; i < pts.length; i++) {
        arr[i * 2] = pts[i].x;
        arr[i * 2 + 1] = pts[i].y;
      }
      corners = cv.matFromArray(pts.length, 1, cv.CV_32FC2, arr);
      const term = new cv.TermCriteria(cv.TermCriteria_EPS + cv.TermCriteria_MAX_ITER, 30, 0.05);
      cv.cornerSubPix(gray, corners, new cv.Size(5, 5), new cv.Size(-1, -1), term);
      const data = corners.data32F;
      const refined = [];
      for (let i = 0; i < pts.length; i++) {
        refined.push({ x: data[i * 2], y: data[i * 2 + 1] });
      }
      return refined;
    } catch (e) {
      console.debug('corner refine failed', e);
      return pts;
    } finally {
      if (corners) corners.delete();
    }
  }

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

      const median = computeMedian(blur);
      const lowerGuess = Math.round(median * 0.66);
      const upperGuess = Math.round(median * 1.33);
      let lower = Math.max(20, Math.min(lowerGuess, upperGuess - 5));
      let upper = Math.min(240, Math.max(upperGuess, lower + 20));
      if (upper <= lower) { upper = Math.min(240, lower + 30); }
      cv.Canny(blur, edges, lower, upper, 3, false);
      cv.dilate(edges, edges, kernel);
      cv.erode(edges, edges, kernel);

      // Edges preview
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
      let best = null, bestScore = -Infinity;
      for (let i=0;i<contours.size();i++) {
        const cnt = contours.get(i);
        const peri = cv.arcLength(cnt, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
        if (approx.rows === 4) {
          const area = cv.contourArea(approx);
          if (area > 10) {
            const ordered = orderQuad(matToPoints(approx));
            if (quadSane(ordered)) {
              const score = scoreQuad(ordered, area, dw, dh);
              if (score > bestScore) {
                bestScore = score;
                best = ordered.map(p => ({...p}));
              }
            }
          }
        }
        approx.delete();
        cnt.delete();
      }
      hierarchy.delete(); contours.delete();

      vCtx.lineWidth = 3; vCtx.strokeStyle = 'rgba(255,221,0,0.95)';
      if (best) {
        const refined = refineCorners(gray, best);
        const scaleX = W/dw, scaleY = H/dh;
        const pts = refined.map(p => ({ x: p.x * scaleX, y: p.y * scaleY }));

        // order TL,TR,BR,BL
        const ordered = orderQuad(pts);

        // --- aspect guard for receipts ----
        const wTop = Math.hypot(ordered[1].x - ordered[0].x, ordered[1].y - ordered[0].y);
        const wBot = Math.hypot(ordered[2].x - ordered[3].x, ordered[2].y - ordered[3].y);
        const hL   = Math.hypot(ordered[3].x - ordered[0].x, ordered[3].y - ordered[0].y);
        const hR   = Math.hypot(ordered[2].x - ordered[1].x, ordered[2].y - ordered[1].y);
        const estW = Math.max(wTop, wBot);
        const estH = Math.max(hL, hR);
        const ar = estH / Math.max(1, estW);
        // Receipts are tall-ish; ignore too-wide or absurdly tall shapes
        if (RECEIPT_MODE && (ar < 1.2 || ar > 6.0)) {
          lastWarpOK = false;
        } else {
          // Smooth quad to reduce jitter
          if (!qSmooth) qSmooth = ordered.map(p => ({...p}));
          else {
            for (let i=0;i<4;i++){
              qSmooth[i].x = qSmooth[i].x*(1-QUAD_SMOOTH) + ordered[i].x*QUAD_SMOOTH;
              qSmooth[i].y = qSmooth[i].y*(1-QUAD_SMOOTH) + ordered[i].y*QUAD_SMOOTH;
            }
          }
          bestQuad = qSmooth;
          lastWarpOK = true;

          // draw yellow border
          vCtx.beginPath();
          vCtx.moveTo(bestQuad[0].x, bestQuad[0].y);
          for (let i=1;i<4;i++) vCtx.lineTo(bestQuad[i].x, bestQuad[i].y);
          vCtx.closePath(); vCtx.stroke();
        }
      } else {
        bestQuad = null; lastWarpOK = false;
      }

      src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete(); kernel.delete();
    } catch (e) {
      try { src.delete(); small.delete(); gray.delete(); blur.delete(); edges.delete(); kernel.delete(); } catch {}
      console.error(e);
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
    if (!bestQuad) { flashStatus("No document detected — hold steady."); return; }

    // 1) Capture highest-res frame
    const frame = await captureFullSensorFrame();
    const W = frame.width, H = frame.height;

    // 2) Scale quad from preview to full-res
    const scaleX = W / els.view.width;
    const scaleY = H / els.view.height;
    const quadHi = bestQuad.map(p => ({ x: p.x * scaleX, y: p.y * scaleY }));

    // 3) Decide output size
    let targetW, targetH;
    if (RECEIPT_MODE) {
      const widthTop = Math.hypot(quadHi[1].x - quadHi[0].x, quadHi[1].y - quadHi[0].y);
      const widthBot = Math.hypot(quadHi[2].x - quadHi[3].x, quadHi[2].y - quadHi[3].y);
      const heightL  = Math.hypot(quadHi[3].x - quadHi[0].x, quadHi[3].y - quadHi[0].y);
      const heightR  = Math.hypot(quadHi[2].x - quadHi[1].x, quadHi[2].y - quadHi[1].y);
      const estW = Math.max(widthTop, widthBot);
      const estH = Math.max(heightL, heightR);
      const aspect = Math.max(1.0, estH / Math.max(1, estW)); // tall factor

      targetW = OUTPUT_WIDTH;
      targetH = Math.min(Math.round(OUTPUT_WIDTH * aspect), MAX_OUTPUT_HEIGHT);
    } else if (USE_A4_OUTPUT) {
      targetW = A4.w; targetH = A4.h;
    } else {
      const widthTop = Math.hypot(quadHi[1].x - quadHi[0].x, quadHi[1].y - quadHi[0].y);
      const widthBot = Math.hypot(quadHi[2].x - quadHi[3].x, quadHi[2].y - quadHi[3].y);
      const heightL  = Math.hypot(quadHi[3].x - quadHi[0].x, quadHi[3].y - quadHi[0].y);
      const heightR  = Math.hypot(quadHi[2].x - quadHi[1].x, quadHi[2].y - quadHi[1].y);
      const baseW = Math.max(widthTop, widthBot);
      const baseH = Math.max(heightL, heightR);
      let long = Math.max(baseW, baseH) * AUTO_SCALE;
      if (long > MAX_LONG_SIDE) long = MAX_LONG_SIDE;
      const aspect = baseW / baseH;
      if (aspect >= 1) { targetW = Math.round(long); targetH = Math.round(long / aspect); }
      else { targetH = Math.round(long); targetW = Math.round(long * aspect); }
    }

    // 4) Warp from full-res to target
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

    // 5) Enhance
    let enhanced = enhanceY(warped); // Mat RGB

    // 6) Ensure portrait orientation (receipts)
    if (RECEIPT_MODE && enhanced.cols > enhanced.rows) {
      const rotated = new cv.Mat();
      cv.rotate(enhanced, rotated, cv.ROTATE_90_COUNTERCLOCKWISE);
      enhanced.delete(); enhanced = rotated;
    }

    // 7) Resize to standardized receipt size
    const sized = new cv.Mat();
    cv.resize(enhanced, sized, new cv.Size(targetW, targetH), 0, 0, cv.INTER_CUBIC);

    // 8) White padded canvas for uniform borders
    const canvasW = targetW + PAD*2;
    const canvasH = targetH + PAD*2;
    els.result.width = canvasW; els.result.height = canvasH;

    const white = new cv.Mat(canvasH, canvasW, cv.CV_8UC3, new cv.Scalar(255,255,255));
    const roi = white.roi(new cv.Rect(PAD, PAD, targetW, targetH));
    sized.copyTo(roi);

    // 9) Blit to <canvas>
    const outRGBA = new cv.Mat();
    cv.cvtColor(white, outRGBA, cv.COLOR_RGB2RGBA);
    const img = new ImageData(new Uint8ClampedArray(outRGBA.data), canvasW, canvasH);
    rCtx.putImageData(img, 0, 0);

    // cleanup
    outRGBA.delete(); white.delete(); sized.delete(); enhanced.delete();
    warped.delete(); srcRGB.delete(); M.delete(); srcPts.delete(); dstPts.delete(); src.delete();

    els.btnDownload.disabled = true; // minor iOS quirk
    setTimeout(()=> els.btnDownload.disabled = false, 120);
    flashStatus("Captured (receipt size) ✓");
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
    if (fmt === 'png') {
      els.result.toBlob((blob) => saveBlob(blob, `receipt_${Date.now()}.png`), 'image/png', 1);
    } else {
      els.result.toBlob((blob) => saveBlob(blob, `receipt_${Date.now()}.jpg`), 'image/jpeg', 0.92);
    }
  }
  function saveBlob(blob, filename){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // =========================
  // Helpers & wiring
  // =========================
  function setButtons(running){
    els.btnStart.disabled = running;
    els.btnStop.disabled = !running;
    els.btnScan.disabled = !running || !lastWarpOK;
  }
  function flashStatus(text){ els.status.textContent = text; setTimeout(()=> els.status.textContent='Ready', 1200); }

  (async function init(){
    try { await loadOpenCV(); els.status.textContent = 'opencv: ready'; setButtons(false); }
    catch(e){ els.status.textContent = 'opencv: failed to load'; console.error(e); }
  })();

  els.btnStart.addEventListener('click', async ()=>{
    try { await startCamera(); setButtons(true); els.status.textContent='Camera: on'; }
    catch(e){ els.status.textContent='Camera: failed'; console.error(e); }
  });
  els.btnStop.addEventListener('click', ()=>{ stopCamera(); setButtons(false); els.status.textContent='Camera: off'; });
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnScan.addEventListener('click', captureAndCrop);
  els.btnDownload.addEventListener('click', downloadResult);

  // Optional console hooks
  window.ReceiptScanner = {
    start: ()=>els.btnStart.click(),
    stop: ()=>els.btnStop.click(),
    capture: ()=>els.btnScan.click(),
    torch: toggleTorch
  };
})();
