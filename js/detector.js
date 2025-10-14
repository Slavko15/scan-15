/* detector.js — robust document detection for receipts
   Fixes:
   1) Polarity-aware mask (Lab → Gray fallback)
   2) Guaranteed fallback rectangle
   3) Softer gates for receipts
   4) Debug toggles:
      - __showMask : shows mask thumbnail
      - __showQuad : shows detection frame + quad overlay
*/

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(a / 2);
}

// ---------- Debug canvases ----------
function ensureCanvas(id, style) {
  let c = document.getElementById(id);
  if (!c) {
    c = document.createElement('canvas');
    c.id = id;
    Object.assign(c.style, style);
    document.body.appendChild(c);
  }
  return c;
}
function ensureMaskCanvas() {
  return ensureCanvas('maskDebug', {
    position: 'fixed', left: '8px', bottom: '8px',
    width: '240px', height: 'auto', zIndex: 9999,
    border: '1px solid #3a8', background: '#000'
  });
}
function ensureQuadCanvas() {
  return ensureCanvas('quadDebug', {
    position: 'fixed', left: '260px', bottom: '8px',
    width: '300px', height: 'auto', zIndex: 9999,
    border: '1px solid #8a3', background: '#000'
  });
}
function drawPoly(ctx, pts, color='#48ff8c') {
  if (!pts || pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pts[0].x + 0.5, pts[0].y + 0.5);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x + 0.5, pts[i].y + 0.5);
  ctx.closePath();
  ctx.stroke();
  // draw corner dots
  ctx.fillStyle = color;
  for (const p of pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI*2); ctx.fill(); }
  ctx.restore();
}

// --- Utility: largest contour → 4-point quad (fallback to bounding rect) ---
function quadFromMask(maskMat) {
  const cs = new cv.MatVector(), h = new cv.Mat();
  cv.findContours(maskMat, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best = null, bestArea = 0;
  for (let i = 0; i < cs.size(); i++) {
    const cnt = cs.get(i);
    const a = cv.contourArea(cnt);
    if (a > bestArea) { bestArea = a; best = cnt; }
  }
  if (!best) { cs.delete(); h.delete(); return null; }

  const peri = cv.arcLength(best, true);
  const approx = new cv.Mat();
  cv.approxPolyDP(best, approx, 0.02 * peri, true);
  let quad = null;

  if (approx.rows === 4 && cv.isContourConvex(approx)) {
    quad = [];
    for (let j = 0; j < 4; j++) { const p = approx.intPtr(j, 0); quad.push({ x: p[0], y: p[1] }); }
  } else {
    const r = cv.boundingRect(best);
    quad = [
      { x: r.x, y: r.y },
      { x: r.x + r.width, y: r.y },
      { x: r.x + r.width, y: r.y + r.height },
      { x: r.x, y: r.y + r.height },
    ];
  }

  approx.delete(); cs.delete(); h.delete();
  return quad;
}

// --- Main entry: find document corners (SYNC) ---
export function findDocumentQuad(srcRGBA) {
  const cands = [];
  let debugBrightMask = null; // for __showMask / __showQuad

  try {
    // 1) luminance channel (Lab L preferred, gray fallback)
    let L = new cv.Mat();
    try {
      if ("COLOR_RGBA2Lab" in cv) {
        const lab = new cv.Mat();
        cv.cvtColor(srcRGBA, lab, cv.COLOR_RGBA2Lab);
        const ch = new cv.MatVector(); cv.split(lab, ch);
        L = ch.get(0);
        lab.delete(); ch.delete();
      } else {
        cv.cvtColor(srcRGBA, L, cv.COLOR_RGBA2GRAY);
      }
    } catch { cv.cvtColor(srcRGBA, L, cv.COLOR_RGBA2GRAY); }

    // 2) illumination flatten + normalize
    const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(31, 31));
    const bg = new cv.Mat();
    cv.morphologyEx(L, bg, cv.MORPH_OPEN, k);
    cv.subtract(L, bg, L);
    cv.normalize(L, L, 0, 255, cv.NORM_MINMAX);

    // 3) polarity masks (bright & dark)
    const bright = new cv.Mat(); cv.threshold(L, bright, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    const inv = new cv.Mat(); cv.bitwise_not(L, inv);
    const dark = new cv.Mat(); cv.threshold(inv, dark, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);

    // 4) morphology to consolidate the paper region
    const closeK = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15));
    const openK  = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));
    [bright, dark].forEach(m => {
      cv.morphologyEx(m, m, cv.MORPH_CLOSE, closeK);
      cv.morphologyEx(m, m, cv.MORPH_OPEN,  openK);
    });

    // keep bright for debug thumbnails
    if (window.__showMask || window.__showQuad) debugBrightMask = bright.clone();

    // 5) candidates from both masks
    const qBright = quadFromMask(bright);
    const qDark   = quadFromMask(dark);
    if (qBright) cands.push({ area: polyArea(qBright), pts: qBright, src: 'bright' });
    if (qDark)   cands.push({ area: polyArea(qDark),   pts: qDark,   src: 'dark' });

    L.delete(); bg.delete(); k.delete(); inv.delete(); closeK.delete(); openK.delete();
    bright.delete(); dark.delete();
  } catch (err) {
    console.warn('Detection failed:', err);
  }

  // 6) choose best, order TL,TR,BR,BL
  if (cands.length) {
    cands.sort((a,b)=>b.area-a.area);
    let q = cands[0].pts;

    const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
    const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
    const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
    const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
    q = [tl,tr,br,bl];

    // DEBUG: show detection frame + quad
    if (window.__showQuad) {
      const qc = ensureQuadCanvas();
      qc.width = srcRGBA.cols; qc.height = srcRGBA.rows;
      cv.imshow(qc, srcRGBA);
      const ctx = qc.getContext('2d');
      drawPoly(ctx, q, '#48ff8c');
      // also overlay the bright mask as faint background if desired:
      // if (debugBrightMask) { cv.imshow(qc, debugBrightMask); drawPoly(ctx, q, '#48ff8c'); }
    }
    if (window.__showMask && debugBrightMask) {
      const mc = ensureMaskCanvas();
      mc.width = debugBrightMask.cols; mc.height = debugBrightMask.rows;
      cv.imshow(mc, debugBrightMask);
      debugBrightMask.delete();
    } else if (debugBrightMask) {
      debugBrightMask.delete();
    }

    return q;
  }

  // 7) fallback: bounding rect of largest blob (grayscale Otsu)
  try{
    const g=new cv.Mat(); cv.cvtColor(srcRGBA,g,cv.COLOR_RGBA2GRAY);
    const bin=new cv.Mat(); cv.threshold(g,bin,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
    const k2=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(15,15));
    cv.morphologyEx(bin,bin,cv.MORPH_CLOSE,k2);
    const q=quadFromMask(bin);
    // Debug views when no primary candidate:
    if (window.__showMask) {
      const mc = ensureMaskCanvas();
      mc.width = bin.cols; mc.height = bin.rows; cv.imshow(mc, bin);
    }
    if (window.__showQuad) {
      const qc = ensureQuadCanvas();
      qc.width = srcRGBA.cols; qc.height = srcRGBA.rows; cv.imshow(qc, srcRGBA);
      if (q) { const ctx = qc.getContext('2d'); drawPoly(ctx, q, '#ffdd55'); }
    }
    g.delete(); bin.delete(); k2.delete();
    if (q) return q;
  }catch{}

  // 8) absolute fallback: centered 70% box (ensures overlay & crop)
  const W=srcRGBA.cols, H=srcRGBA.rows, s=0.7;
  const w=Math.round(W*s), h=Math.round(H*s);
  const x=Math.round((W-w)/2), y=Math.round((H-h)/2);
  const q = [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];

  if (window.__showQuad) {
    const qc = ensureQuadCanvas();
    qc.width = W; qc.height = H; cv.imshow(qc, srcRGBA);
    const ctx = qc.getContext('2d'); drawPoly(ctx, q, '#ff6');
  }
  if (window.__showMask && debugBrightMask) {
    const mc = ensureMaskCanvas();
    mc.width = debugBrightMask.cols; mc.height = debugBrightMask.rows; cv.imshow(mc, debugBrightMask);
    debugBrightMask.delete();
  }

  return q;
}

// --- Gate: checks if candidate looks like a document (softer thresholds) ---
export function isDocCandidate(quad, imgW, imgH) {
  const area = polyArea(quad);
  const areaRatio = area / (imgW * imgH);

  const wTop = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
  const wBot = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
  const hLeft = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
  const hRight = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
  const w = Math.max(wTop, wBot), h = Math.max(hLeft, hRight);
  const ar = w / Math.max(1, h);
  const hFrac = h / imgH;

  if (hFrac < 0.34 && areaRatio < 0.08) return { ok:false, reason:'Move closer' };
  if (hFrac >= 0.34 && areaRatio < 0.05) return { ok:false, reason:'Move closer' };
  if (ar < 0.18 || ar > 3.8) return { ok:false, reason:'Adjust angle' };

  const inner={ x0: imgW*0.08, y0: imgH*0.08, x1: imgW*0.92, y1: imgH*0.92 };
  const centered = quad.every(p => p.x>=inner.x0 && p.x<=inner.x1 && p.y>=inner.y0 && p.y<=inner.y1);
  if (!centered) return { ok:false, reason:'Center document' };

  return { ok:true, reason:'Hold steady…' };
}
