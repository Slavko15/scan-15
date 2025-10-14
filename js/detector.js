// detector.js — robust, synchronous detector with guarded polarity route + guaranteed fallback
// Exports: findDocumentQuad, isDocCandidate, enhanceAuto, removeShadow, superRes2x

/* -------------------- small JS helpers (no cv at top-level) -------------------- */
function polyArea(pts){
  let a=0; for(let i=0;i<pts.length;i++){ const j=(i+1)%pts.length; a+=pts[i].x*pts[j].y - pts[j].x*pts[i].y; }
  return Math.abs(a/2);
}

/* -------------------- illumination & primitives (cv only inside) -------------------- */
function illumCorrectGray(src){
  const g=new cv.Mat(); cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
  const bg=new cv.Mat(); cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
  const corr=new cv.Mat(); cv.subtract(g,bg,corr); cv.normalize(corr,corr,0,255,cv.NORM_MINMAX);
  g.delete(); k.delete(); bg.delete(); return corr; // 8U
}
function autoCanny(gray){
  const hist=new cv.Mat(), mask=new cv.Mat();
  cv.calcHist(gray,[0],mask,hist,[256],[0,256]);
  let total=gray.rows*gray.cols, s=0, med=0;
  for(let i=0;i<256;i++){ s+=hist.data32F[i]; if(s>=total/2){ med=i; break; } }
  hist.delete(); mask.delete();
  const sigma=.33;
  return { lower: Math.max(0,(1-sigma)*med), upper: Math.min(255,(1+sigma)*med) };
}

/* -------------------- edge / mask routes -------------------- */
function edgesA(src){ // CLAHE + bilateral + autoCanny
  const corr=illumCorrectGray(src);
  const clahe=new cv.CLAHE(2.0,new cv.Size(8,8));
  const eq=new cv.Mat(); clahe.apply(corr,eq);
  const blur=new cv.Mat(); cv.bilateralFilter(eq,blur,7,75,75);
  const th=autoCanny(blur);
  const e=new cv.Mat(); cv.Canny(blur,e,th.lower,th.upper);
  clahe.delete(); eq.delete(); blur.delete(); corr.delete(); return e;
}
function edgesScharr(src){ // strong on faint borders
  const corr=illumCorrectGray(src);
  const gx=new cv.Mat(), gy=new cv.Mat();
  cv.Scharr(corr,gx,cv.CV_16S,1,0); cv.Scharr(corr,gy,cv.CV_16S,0,1);
  const ax=new cv.Mat(), ay=new cv.Mat(); cv.convertScaleAbs(gx,ax); cv.convertScaleAbs(gy,ay);
  const mag=new cv.Mat(); cv.addWeighted(ax,.5,ay,.5,0,mag);
  const edges=new cv.Mat(); cv.threshold(mag,edges,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
  cv.medianBlur(edges,edges,3);
  corr.delete(); gx.delete(); gy.delete(); ax.delete(); ay.delete(); mag.delete(); return edges;
}

/* ---- polarity masks with guard: prefer Lab L, fallback to grayscale ---- */
function maskPolarityLab(src){
  const lab=new cv.Mat(); cv.cvtColor(src,lab,cv.COLOR_RGBA2Lab); // may throw on some builds
  const planes=new cv.MatVector(); cv.split(lab,planes);
  const L=planes.get(0);

  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
  const bg=new cv.Mat(); cv.morphologyEx(L,bg,cv.MORPH_OPEN,k);
  const flat=new cv.Mat(); cv.subtract(L,bg,flat); cv.normalize(flat,flat,0,255,cv.NORM_MINMAX);

  const bright=new cv.Mat(); cv.threshold(flat,bright,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
  const inv=new cv.Mat(); cv.bitwise_not(flat,inv);
  const dark=new cv.Mat(); cv.threshold(inv,dark,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);

  const kClose=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(15,15));
  const kOpen =cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(7,7));
  cv.morphologyEx(bright,bright,cv.MORPH_CLOSE,kClose); cv.morphologyEx(bright,bright,cv.MORPH_OPEN,kOpen);
  cv.morphologyEx(dark,dark,cv.MORPH_CLOSE,kClose);     cv.morphologyEx(dark,dark,cv.MORPH_OPEN,kOpen);

  lab.delete(); L.delete(); planes.delete(); k.delete(); bg.delete(); flat.delete(); inv.delete(); kClose.delete(); kOpen.delete();
  return { bright, dark };
}
function maskPolarityGray(src){ // fallback if Lab unsupported
  const g=new cv.Mat(); cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
  const bg=new cv.Mat(); cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
  const flat=new cv.Mat(); cv.subtract(g,bg,flat); cv.normalize(flat,flat,0,255,cv.NORM_MINMAX);

  const bright=new cv.Mat(); cv.threshold(flat,bright,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
  const inv=new cv.Mat(); cv.bitwise_not(flat,inv);
  const dark=new cv.Mat(); cv.threshold(inv,dark,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);

  const kClose=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(15,15));
  const kOpen =cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(7,7));
  cv.morphologyEx(bright,bright,cv.MORPH_CLOSE,kClose); cv.morphologyEx(bright,bright,cv.MORPH_OPEN,kOpen);
  cv.morphologyEx(dark,dark,cv.MORPH_CLOSE,kClose);     cv.morphologyEx(dark,dark,cv.MORPH_OPEN,kOpen);

  g.delete(); k.delete(); bg.delete(); flat.delete(); inv.delete(); kClose.delete(); kOpen.delete();
  return { bright, dark };
}

/* -------------------- contour → quad helpers -------------------- */
function hullQuad(cnt){
  const hull=new cv.Mat(); cv.convexHull(cnt,hull,false,true);
  const peri=cv.arcLength(hull,true);
  const approx=new cv.Mat(); cv.approxPolyDP(hull,approx,0.02*peri,true);
  let quad=null;
  if(approx.rows>=4){
    const pts=[]; for(let j=0;j<approx.rows;j++){ const p=approx.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
    const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
    const tl=pts.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=pts.reduce((a,b)=>sum(a)>sum(b)?a:b);
    const tr=pts.reduce((a,b)=>diff(a)>diff(b)?a:b);
    const bl=pts.reduce((a,b)=>diff(a)<diff(b)?a:b);
    quad=[tl,tr,br,bl];
  }
  hull.delete(); approx.delete(); return quad;
}
function quadFromMask(maskMat){
  const cs=new cv.MatVector(), h=new cv.Mat();
  cv.findContours(maskMat, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best=null, bestArea=0;
  for(let i=0;i<cs.size();i++){
    const cnt=cs.get(i); const a=cv.contourArea(cnt);
    if(a>bestArea){ bestArea=a; best=cnt; }
  }
  if(!best){ cs.delete(); h.delete(); return null; }
  const peri=cv.arcLength(best,true);
  const approx=new cv.Mat(); cv.approxPolyDP(best,approx,0.02*peri,true);
  let quad=null;
  if(approx.rows===4 && cv.isContourConvex(approx)){
    quad=[]; for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); quad.push({x:p[0],y:p[1]}); }
  }else{
    const h2=new cv.Mat(); cv.convexHull(best,h2,false,true);
    const peri2=cv.arcLength(h2,true);
    const a2=new cv.Mat(); cv.approxPolyDP(h2,a2,0.02*peri2,true);
    if(a2.rows===4 && cv.isContourConvex(a2)){
      quad=[]; for(let j=0;j<4;j++){ const p=a2.intPtr(j,0); quad.push({x:p[0],y:p[1]}); }
    }else{
      const r=cv.boundingRect(best);
      quad=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}];
    }
    h2.delete(); a2.delete();
  }
  approx.delete(); cs.delete(); h.delete(); return quad;
}

/* -------------------- Helper to extract corner points from contour -------------------- */
function getCornerPointsFromContour(contour) {
  // Get minimum area rectangle to find center
  const rect = cv.minAreaRect(contour);
  const center = rect.center;
  
  let topLeftPoint = null, topLeftDistance = 0;
  let topRightPoint = null, topRightDistance = 0;
  let bottomLeftPoint = null, bottomLeftDistance = 0;
  let bottomRightPoint = null, bottomRightDistance = 0;
  
  // Iterate through contour points and categorize by quadrant
  for (let i = 0; i < contour.data32S.length; i += 2) {
    const point = { x: contour.data32S[i], y: contour.data32S[i + 1] };
    const distance = Math.hypot(point.x - center.x, point.y - center.y);
    
    if (point.x < center.x && point.y < center.y) {
      // Top-left quadrant
      if (distance > topLeftDistance) {
        topLeftPoint = point;
        topLeftDistance = distance;
      }
    } else if (point.x > center.x && point.y < center.y) {
      // Top-right quadrant
      if (distance > topRightDistance) {
        topRightPoint = point;
        topRightDistance = distance;
      }
    } else if (point.x < center.x && point.y > center.y) {
      // Bottom-left quadrant
      if (distance > bottomLeftDistance) {
        bottomLeftPoint = point;
        bottomLeftDistance = distance;
      }
    } else if (point.x > center.x && point.y > center.y) {
      // Bottom-right quadrant
      if (distance > bottomRightDistance) {
        bottomRightPoint = point;
        bottomRightDistance = distance;
      }
    }
  }
  
  // Return points in order: TL, TR, BR, BL
  return [topLeftPoint, topRightPoint, bottomRightPoint, bottomLeftPoint];
}

/* -------------------- Improved detection with simpler approach -------------------- */
function detectSimple(srcRGBA) {
  let gray, blur, thresh, contours, hierarchy;
  
  try {
    // Convert to grayscale
    gray = new cv.Mat();
    cv.cvtColor(srcRGBA, gray, cv.COLOR_RGBA2GRAY);
    
    // Apply Gaussian blur (matching opencvjs-document-scanner parameters)
    blur = new cv.Mat();
    cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
    
    // Apply Otsu thresholding
    thresh = new cv.Mat();
    cv.threshold(blur, thresh, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    
    // Find contours
    contours = new cv.MatVector();
    hierarchy = new cv.Mat();
    cv.findContours(thresh, contours, hierarchy, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE);
    
    // Find the largest contour (must be at least 5% of image area to be valid)
    const minArea = srcRGBA.rows * srcRGBA.cols * 0.05;
    let maxArea = 0;
    let maxContourIndex = -1;
    for (let i = 0; i < contours.size(); i++) {
      const contourArea = cv.contourArea(contours.get(i));
      if (contourArea > maxArea && contourArea > minArea) {
        maxArea = contourArea;
        maxContourIndex = i;
      }
    }
    
    let points = null;
    if (maxContourIndex >= 0) {
      const maxContour = contours.get(maxContourIndex);
      points = getCornerPointsFromContour(maxContour);
    }
    
    return points;
  } catch (e) {
    console.warn('Simple detection failed:', e);
    return null;
  } finally {
    // Clean up resources
    if (gray) gray.delete();
    if (blur) blur.delete();
    if (thresh) thresh.delete();
    if (contours) contours.delete();
    if (hierarchy) hierarchy.delete();
  }
}

/* -------------------- PUBLIC: find quad (SYNC) -------------------- */
/**
 * Detects document boundaries in an image using multiple detection strategies.
 * 
 * Strategy:
 * 1. PRIMARY: Simple Gaussian blur + Otsu threshold (most reliable for clear documents)
 * 2. ROUTE A: CLAHE + Canny edge detection (good for low contrast)
 * 3. ROUTE B: Polarity-based detection (handles white-on-dark and dark-on-white)
 * 4. ROUTE C: Scharr gradients (backup for faint borders)
 * 5. FALLBACK: Illumination-corrected Otsu
 * 6. LAST RESORT: Centered default box
 * 
 * Returns quad in [TL, TR, BR, BL] order
 */
export function findDocumentQuad(srcRGBA) {
  // ============================================================================
  // OPTIMIZATION: Using ONLY the simple detection route (matching opencvjs-document-scanner)
  // This improves detection accuracy and performance by avoiding competing strategies.
  // Other routes (A, B, C, D) are commented out below but can be re-enabled if needed.
  // ============================================================================
  
  // --- PRIMARY ROUTE: Simple detection (most reliable) ---
  // Based on reference implementation: simpler is often better
  // This matches the working opencvjs-document-scanner approach
  try {
    const simpleQuad = detectSimple(srcRGBA);
    if (simpleQuad && simpleQuad.every(p => p !== null)) {
      // Normalize quad to [TL, TR, BR, BL] order
      const sum = p => p.x + p.y, diff = p => p.x - p.y;
      const tl = simpleQuad.reduce((a, b) => sum(a) < sum(b) ? a : b);
      const br = simpleQuad.reduce((a, b) => sum(a) > sum(b) ? a : b);
      const tr = simpleQuad.reduce((a, b) => diff(a) > diff(b) ? a : b);
      const bl = simpleQuad.reduce((a, b) => diff(a) < diff(b) ? a : b);
      return [tl, tr, br, bl];
    }
  } catch (e) {
    console.warn('Simple detection failed:', e);
  }

  /* ============================================================================
   * DISABLED ROUTES (kept for reference, can be re-enabled if needed)
   * ============================================================================
   * 
   * These routes add complexity and can compete with the simple detection,
   * leading to less reliable results. They are commented out to improve
   * detection accuracy and match the opencvjs-document-scanner behavior.
   * 
   * To re-enable: uncomment the code below and restore the candidates array.
   * ============================================================================

  const candidates = [];
  
  // Simple route would add to candidates here
  try {
    const simpleQuad = detectSimple(srcRGBA);
    if (simpleQuad && simpleQuad.every(p => p !== null)) {
      candidates.push({ area: polyArea(simpleQuad), pts: simpleQuad, src: "simple" });
    }
  } catch (e) { }

  // --- ROUTE A: Canny + hulls (baseline edges) ---
  try {
    const eA = edgesA(srcRGBA);
    const csA = new cv.MatVector(), hA = new cv.Mat();
    cv.findContours(eA, csA, hA, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < csA.size(); i++) {
      const cnt = csA.get(i);
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat(); cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
      if (approx.rows === 4 && cv.isContourConvex(approx)) {
        const a = cv.contourArea(approx);
        const pts = [];
        for (let j = 0; j < 4; j++) { const p = approx.intPtr(j, 0); pts.push({ x: p[0], y: p[1] }); }
        candidates.push({ area: a, pts, src: "A" });
      } else {
        const q = hullQuad(cnt);
        if (q) candidates.push({ area: cv.contourArea(cnt), pts: q, src: "A-hull" });
      }
      approx.delete(); cnt.delete();
    }
    eA.delete(); csA.delete(); hA.delete();
  } catch (e) { }

  // --- ROUTE B: polarity mask (Lab preferred, gray fallback) ---
  try {
    let masks;
    try {
      if ("COLOR_RGBA2Lab" in cv && Number.isInteger(cv.COLOR_RGBA2Lab)) {
        masks = maskPolarityLab(srcRGBA);
      } else masks = maskPolarityGray(srcRGBA);
    } catch { masks = maskPolarityGray(srcRGBA); }

    const qb = quadFromMask(masks.bright);
    const qd = quadFromMask(masks.dark);
    if (qb) candidates.push({ area: polyArea(qb), pts: qb, src: "B-bright" });
    if (qd) candidates.push({ area: polyArea(qd), pts: qd, src: "B-dark" });
    masks.bright.delete(); masks.dark.delete();
  } catch (e) { }

  // --- ROUTE C: Scharr backup ---
  try {
    const eC = edgesScharr(srcRGBA);
    const csC = new cv.MatVector(), hC = new cv.Mat();
    cv.findContours(eC, csC, hC, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < csC.size(); i++) {
      const cnt = csC.get(i);
      const q = hullQuad(cnt);
      if (q) candidates.push({ area: cv.contourArea(cnt), pts: q, src: "C-scharr" });
      cnt.delete();
    }
    eC.delete(); csC.delete(); hC.delete();
  } catch (e) { }

  // --- Pick best candidate ---
  if (candidates.length) {
    candidates.sort((a, b) => b.area - a.area);
    const q = candidates[0].pts;
    const sum = p => p.x + p.y, diff = p => p.x - p.y;
    const tl = q.reduce((a, b) => sum(a) < sum(b) ? a : b);
    const br = q.reduce((a, b) => sum(a) > sum(b) ? a : b);
    const tr = q.reduce((a, b) => diff(a) > diff(b) ? a : b);
    const bl = q.reduce((a, b) => diff(a) < diff(b) ? a : b);
    return [tl, tr, br, bl];
  }

  // --- ROUTE D: FALLBACK Otsu with illumination correction ---
  try {
    const g = illumCorrectGray(srcRGBA);
    const bin = new cv.Mat(); cv.threshold(g, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    const k1 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(13, 13));
    const k2 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));
    cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, k1);
    cv.morphologyEx(bin, bin, cv.MORPH_OPEN, k2);
    const q = quadFromMask(bin);
    g.delete(); bin.delete(); k1.delete(); k2.delete();
    if (q) {
      const sum = p => p.x + p.y, diff = p => p.x - p.y;
      const tl = q.reduce((a, b) => sum(a) < sum(b) ? a : b);
      const br = q.reduce((a, b) => sum(a) > sum(b) ? a : b);
      const tr = q.reduce((a, b) => diff(a) > diff(b) ? a : b);
      const bl = q.reduce((a, b) => diff(a) < diff(b) ? a : b);
      return [tl, tr, br, bl];
    }
  } catch { }

  * END OF DISABLED ROUTES
  * ============================================================================ */

  // --- LAST RESORT: centered 70% box ---
  // Only used if simple detection completely fails
  const W = srcRGBA.cols, H = srcRGBA.rows, s = 0.7;
  const w = Math.round(W * s), h = Math.round(H * s);
  const x = Math.round((W - w) / 2), y = Math.round((H - h) / 2);
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h }
  ];
}

/* -------------------- candidate gate (receipt-friendly thresholds) -------------------- */
export function isDocCandidate(quad,imgW,imgH){
  const area=polyArea(quad); const areaRatio=area/(imgW*imgH);
  const wTop=Math.hypot(quad[1].x-quad[0].x,quad[1].y-quad[0].y);
  const wBot=Math.hypot(quad[2].x-quad[3].x,quad[2].y-quad[3].y);
  const hLeft=Math.hypot(quad[3].x-quad[0].x,quad[3].y-quad[0].y);
  const hRight=Math.hypot(quad[2].x-quad[1].x,quad[2].y-quad[1].y);
  const w=Math.max(wTop,wBot), h=Math.max(hLeft,hRight);
  const ar=w/Math.max(1,h), hFrac=h/imgH;

  if(hFrac < 0.34 && areaRatio < 0.12) return {ok:false,reason:'Move closer'};
  if(hFrac >= 0.34 && areaRatio < 0.08) return {ok:false,reason:'Move closer'};
  if(ar < 0.22 || ar > 3.3) return {ok:false,reason:'Adjust angle'};

  // Check if the quad's center is within the inner viewport area
  // This is more robust than checking corners, especially for tall/narrow receipts
  const inner={x0:imgW*0.08,y0:imgH*0.08,x1:imgW*0.92,y1:imgH*0.92};
  const centerX = quad.reduce((sum, p) => sum + p.x, 0) / quad.length;
  const centerY = quad.reduce((sum, p) => sum + p.y, 0) / quad.length;
  const centered = centerX >= inner.x0 && centerX <= inner.x1 && centerY >= inner.y0 && centerY <= inner.y1;
  if(!centered) return {ok:false,reason:'Center document'};
  return {ok:true,reason:'Hold steady…'};
}

/* -------------------- filters -------------------- */
export function enhanceAuto(canvas){
  const src=cv.imread(canvas);
  const gray=new cv.Mat(); cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
  const clahe=new cv.CLAHE(2.0,new cv.Size(8,8));
  const eq=new cv.Mat(); clahe.apply(gray,eq);
  const adj=new cv.Mat(); cv.convertScaleAbs(eq,adj,1.10,3);
  const blur=new cv.Mat(); cv.GaussianBlur(adj,blur,new cv.Size(0,0),1.5);
  const sharp=new cv.Mat(); cv.addWeighted(adj,1.4,blur,-0.4,0,sharp);
  const rgba=new cv.Mat(); cv.cvtColor(sharp,rgba,cv.COLOR_GRAY2RGBA);
  const out=document.createElement('canvas'); out.width=canvas.width; out.height=canvas.height; cv.imshow(out,rgba);
  clahe.delete(); src.delete(); gray.delete(); eq.delete(); adj.delete(); blur.delete(); sharp.delete(); rgba.delete();
  return out;
}
export function removeShadow(canvas){
  const src=cv.imread(canvas);
  const gray=new cv.Mat(); cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
  const kernel=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(21,21));
  const bg=new cv.Mat(); cv.morphologyEx(gray,bg,cv.MORPH_OPEN,kernel);
  const diff=new cv.Mat(); cv.subtract(gray,bg,diff); cv.normalize(diff,diff,0,255,cv.NORM_MINMAX);
  const bin=new cv.Mat(); cv.adaptiveThreshold(diff,bin,255,cv.ADAPTIVE_THRESH_GAUSSIAN_C,cv.THRESH_BINARY,21,10);
  const rgba=new cv.Mat(); cv.cvtColor(bin,rgba,cv.COLOR_GRAY2RGBA);
  const out=document.createElement('canvas'); out.width=canvas.width; out.height=canvas.height; cv.imshow(out, rgba);
  src.delete(); gray.delete(); kernel.delete(); bg.delete(); diff.delete(); bin.delete(); rgba.delete();
  return out;
}

/* -------------------- optional ESRGAN upscaling -------------------- */
const ESRGAN_MODEL_URL = window.ESRGAN_MODEL_URL || "";
let esrganModel=null, esrganScale=2;

async function loadEsrgan(){
  if(!ESRGAN_MODEL_URL) return null;
  if(!window.tf) throw new Error('TFJS not loaded');
  if(esrganModel) return esrganModel;
  try{ esrganModel=await tf.loadGraphModel(ESRGAN_MODEL_URL); esrganScale=2; return esrganModel; }
  catch(e){ console.warn('ESRGAN load failed',e); return null; }
}
async function esrganUpscaleCanvas(canvas,tile=256,overlap=16){
  const model=await loadEsrgan(); if(!model) throw new Error('no model');
  await tf.nextFrame();
  const srcW=canvas.width, srcH=canvas.height;
  const out=document.createElement('canvas'); out.width=srcW*esrganScale; out.height=srcH*esrganScale;
  const ctx=out.getContext('2d');
  const tfImg=tf.browser.fromPixels(canvas).toFloat().div(255.0);
  const step=tile-overlap*2;
  for(let y=0;y<srcH;y+=step){
    for(let x=0;x<srcW;x+=step){
      const x0=Math.max(0,x-overlap), y0=Math.max(0,y-overlap);
      const x1=Math.min(srcW,x+tile-overlap), y1=Math.min(srcH,y+tile-overlap);
      const w=x1-x0, h=y1-y0;
      const patch=tfImg.slice([y0,x0,0],[h,w,3]).expandDims(0);
      let pred=model.execute?model.execute(patch):await model.predict(patch);
      if(Array.isArray(pred)) pred=pred[0];
      const outT=pred.squeeze().clipByValue(0,1);
      const upW=Math.round(w*esrganScale), upH=Math.round(h*esrganScale);
      const px=await tf.browser.toPixels(outT);
      const tmp=document.createElement('canvas'); tmp.width=upW; tmp.height=upH;
      tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px),upW,upH),0,0);
      ctx.drawImage(tmp, Math.round(x0*esrganScale), Math.round(y0*esrganScale));
      patch.dispose(); pred.dispose(); outT.dispose(); await tf.nextFrame();
    }
  }
  tfImg.dispose(); return out;
}
function unsharpCanvas(canvas,sigma=1.0,amount=0.35){
  const src=cv.imread(canvas); const blur=new cv.Mat(); cv.GaussianBlur(src,blur,new cv.Size(0,0),sigma);
  const sharp=new cv.Mat(); cv.addWeighted(src,1+amount,blur,-amount,0,sharp);
  const out=document.createElement('canvas'); out.width=canvas.width; out.height=canvas.height; cv.imshow(out,sharp);
  src.delete(); blur.delete(); sharp.delete(); return out;
}
export async function superRes2x(canvas){
  try{ const model=await loadEsrgan(); if(model){ const up=await esrganUpscaleCanvas(canvas,256,16); return unsharpCanvas(up,0.8,0.25); } }
  catch(e){ console.warn('ESRGAN failed',e); }
  try{ if(window.tf){ const t=tf.browser.fromPixels(canvas);
    const r=tf.image.resizeBilinear(t,[canvas.height*2,canvas.width*2],true);
    const px=await tf.browser.toPixels(r);
    const dst=document.createElement('canvas'); dst.width=canvas.width*2; dst.height=canvas.height*2;
    dst.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px),dst.width,dst.height),0,0);
    t.dispose(); r.dispose(); return unsharpCanvas(dst,1.0,0.35);
  }}catch(e){}
  const dst=document.createElement('canvas'); dst.width=canvas.width*2; dst.height=canvas.height*2;
  const ctx=dst.getContext('2d'); ctx.imageSmoothingEnabled=true; ctx.imageSmoothingQuality='high';
  ctx.drawImage(canvas,0,0,dst.width,dst.height);
  return unsharpCanvas(dst,1.0,0.35);
}
