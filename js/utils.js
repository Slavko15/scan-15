// utils.js (ES module)
// Geometry helpers + overlay drawing + coordinate transforms

// ---- Geometry ----
export function polyArea(pts){
  let a = 0;
  for (let i = 0; i < pts.length; i++){
    const j = (i + 1) % pts.length;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(a / 2);
}
export function bboxFromQuad(q){
  const xs = q.map(p => p.x), ys = q.map(p => p.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
export function iouBox(a, b){
  const ix0 = Math.max(a.x0, b.x0), iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1), iy1 = Math.min(a.y1, b.y1);
  const iw = Math.max(0, ix1 - ix0), ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
  const areaB = (b.x1 - b.x0) * (b.y1 - b.y0);
  return inter / Math.max(1, areaA + areaB - inter);
}
export function capCornerStep(prev, next, maxStep){
  const dx = next.x - prev.x, dy = next.y - prev.y;
  const d = Math.hypot(dx, dy);
  if (d <= maxStep) return next;
  const s = maxStep / d;
  return { x: prev.x + dx * s, y: prev.y + dy * s };
}

// ---- Coordinate mapping ----
export function videoToOverlayPoints(points, videoEl, overlayEl){
  const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
  if (!vw || !vh || !points) return points || null;

  const ow = overlayEl.clientWidth, oh = overlayEl.clientHeight;
  const va = vw / vh, oa = ow / oh;

  let drawW, drawH, offX, offY;
  if (va > oa) {
    drawW = ow;
    drawH = ow / va;
    offX = 0;
    offY = (oh - drawH) / 2;
  } else {
    drawH = oh;
    drawW = oh * va;
    offY = 0;
    offX = (ow - drawW) / 2;
  }

  const sx = drawW / vw;
  const sy = drawH / vh;

  return points.map(p => ({ x: p.x * sx + offX, y: p.y * sy + offY }));
}

export function drawVideoPaintRect(overlayEl, videoEl){
  const ctx = overlayEl.getContext('2d');
  const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
  const ow = overlayEl.clientWidth, oh = overlayEl.clientHeight;
  if (!vw || !vh) return;

  const va = vw/vh, oa = ow/oh;
  let drawW, drawH, offX, offY;
  if (va > oa){ drawW = ow; drawH = ow/va; offX = 0; offY = (oh - drawH)/2; }
  else { drawH = oh; drawW = oh*va; offY = 0; offX = (ow - drawW)/2; }

  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = 1;
  ctx.strokeRect(offX, offY, drawW, drawH);
  ctx.restore();
}

// ---- Overlay drawing ----
export function drawOverlay(overlayEl, quad, stableCount){
  const ctx = overlayEl.getContext('2d');
  const w = overlayEl.width;
  const h = overlayEl.height;
  if (!w || !h) return;
  ctx.clearRect(0,0,w,h);

  if (!quad){
    ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.lineWidth = 2;
    const pad = Math.min(w,h) * 0.08;
    ctx.strokeRect(pad,pad, w - pad*2, h - pad*2);
    return;
  }
  const t = Date.now() / 300, pulse = .6 + .4 * Math.sin(t);
  ctx.lineWidth = 3;
  ctx.strokeStyle = (stableCount>15) ? `rgba(72,255,140,${pulse})` : '#fff';
  ctx.beginPath();
  ctx.moveTo(quad[0].x, quad[0].y);
  for (let i=1;i<4;i++) ctx.lineTo(quad[i].x, quad[i].y);
  ctx.closePath(); ctx.stroke();

  ctx.fillStyle = (stableCount>15) ? `rgba(72,255,140,${pulse})` : '#fff';
  quad.forEach(p => { ctx.beginPath(); ctx.arc(p.x,p.y,5,0,Math.PI*2); ctx.fill(); });
}
