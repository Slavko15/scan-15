/* detector.js — Robust document edge + corner detection
   Works on light or dark backgrounds using polarity masks.
   Returns the best 4-corner quadrilateral for overlay drawing.
*/

export async function findDocumentQuad(srcRGBA) {
  const cands = [];

  // --- Route A: Basic Canny + contours (fast path) ---
  try {
    const gray = new cv.Mat();
    cv.cvtColor(srcRGBA, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const edges = new cv.Mat();
    cv.Canny(gray, edges, 60, 150);
    const contours = new cv.MatVector(), hierarchy = new cv.Mat();
    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    let best = null, bestArea = 0;
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
      if (approx.rows === 4 && cv.isContourConvex(approx)) {
        const a = cv.contourArea(approx);
        if (a > bestArea) {
          bestArea = a; best = approx.clone();
        }
      }
      cnt.delete(); approx.delete();
    }

    if (best) {
      const pts = [];
      for (let i = 0; i < 4; i++) {
        const p = best.intPtr(i, 0);
        pts.push({ x: p[0], y: p[1] });
      }
      cands.push({ area: bestArea, pts, src: 'A-Canny' });
      best.delete();
    }

    gray.delete(); edges.delete(); contours.delete(); hierarchy.delete();
  } catch (err) { console.warn('Route A failed', err); }

  // --- Route D: polarity-aware segmentation (new) ---
  try {
    const { brightMask, darkMask } = maskPolarity(srcRGBA);
    const qBright = quadFromMask(brightMask);
    const qDark   = quadFromMask(darkMask);
    if (qBright) cands.push({ area: polyArea(qBright), pts: qBright, src: 'D-bright' });
    if (qDark)   cands.push({ area: polyArea(qDark),   pts: qDark,   src: 'D-dark' });
    brightMask.delete(); darkMask.delete();
  } catch (err) { console.warn('Route D failed', err); }

  // --- choose best candidate ---
  if (cands.length === 0) return null;
  cands.sort((a,b) => b.area - a.area);
  return cands[0].pts;
}

/* ================== helpers =================== */

// Bright-on-dark & dark-on-bright paper mask
function maskPolarity(srcRGBA){
  const lab = new cv.Mat(); cv.cvtColor(srcRGBA, lab, cv.COLOR_RGBA2Lab);
  const ch = new cv.MatVector(); cv.split(lab, ch);
  const L = ch.get(0);

  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(31,31));
  const bg = new cv.Mat(); cv.morphologyEx(L, bg, cv.MORPH_OPEN, k);
  const flat = new cv.Mat(); cv.subtract(L, bg, flat); cv.normalize(flat, flat, 0, 255, cv.NORM_MINMAX);

  const bright = new cv.Mat(); cv.threshold(flat, bright, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  const inv = new cv.Mat(); cv.bitwise_not(flat, inv);
  const dark = new cv.Mat(); cv.threshold(inv, dark, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);

  const closeK = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15,15));
  const openK  = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7,7));
  [bright, dark].forEach(m => {
    cv.morphologyEx(m, m, cv.MORPH_CLOSE, closeK);
    cv.morphologyEx(m, m, cv.MORPH_OPEN,  openK);
  });

  lab.delete(); L.delete(); bg.delete(); flat.delete(); inv.delete();
  ch.delete(); k.delete(); closeK.delete(); openK.delete();
  return { brightMask: bright, darkMask: dark };
}

function quadFromMask(maskMat){
  const cs = new cv.MatVector(), h = new cv.Mat();
  cv.findContours(maskMat, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best=null, bestArea=0;
  for(let i=0;i<cs.size();i++){
    const cnt = cs.get(i);
    const a = cv.contourArea(cnt);
    if(a>bestArea){ bestArea=a; best=cnt; }
  }
  if(!best){ cs.delete(); h.delete(); return null; }

  const peri = cv.arcLength(best, true);
  const approx = new cv.Mat(); cv.approxPolyDP(best, approx, 0.02*peri, true);

  let quad=null;
  if(approx.rows===4 && cv.isContourConvex(approx)){
    quad = [];
    for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); quad.push({x:p[0],y:p[1]}); }
  }else{
    const hull=new cv.Mat(); cv.convexHull(best,hull,false,true);
    const peri2=cv.arcLength(hull,true);
    const approx2=new cv.Mat(); cv.approxPolyDP(hull,approx2,0.02*peri2,true);
    if(approx2.rows===4 && cv.isContourConvex(approx2)){
      quad=[]; for(let j=0;j<4;j++){ const p=approx2.intPtr(j,0); quad.push({x:p[0],y:p[1]}); }
    }else{
      const r=cv.boundingRect(best);
      quad=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}];
    }
    hull.delete(); approx2.delete();
  }
  approx.delete(); cs.delete(); h.delete();
  return quad;
}

function polyArea(pts){
  let a=0; for(let i=0;i<pts.length;i++){
    const j=(i+1)%pts.length;
    a+=pts[i].x*pts[j].y - pts[j].x*pts[i].y;
  }
  return Math.abs(a/2);
}
