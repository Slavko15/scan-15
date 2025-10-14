/* -------------------- PUBLIC: find quad (SYNC) -------------------- */
export function findDocumentQuad(srcRGBA) {
  const candidates = [];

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
  } catch (e) { /* ignore */ }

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
  } catch (e) { /* ignore */ }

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
  } catch (e) { /* ignore */ }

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

  // --- GUARANTEED FALLBACK: grayscale Otsu blob ---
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
  } catch { /* continue */ }

  // --- LAST RESORT: centered 70% box ---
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
