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
/**
 * Convert points from video coordinate space to overlay canvas coordinate space.
 * 
 * This function handles the complex transformation needed when video is displayed
 * with object-fit: contain, which may add letterboxing (black bars).
 * 
 * Coordinate spaces:
 * - Video space: Native camera resolution (e.g., 1920x1080)
 * - Overlay space: CSS pixels of the overlay canvas (e.g., 375x667 on mobile)
 * 
 * The transformation accounts for:
 * 1. Aspect ratio differences between video and container
 * 2. Letterboxing offsets (black bars on sides or top/bottom)
 * 3. Device pixel ratio for high-DPI displays
 * 
 * @param {Array<{x, y}>} points - Points in video coordinate space
 * @param {HTMLVideoElement} videoEl - Video element
 * @param {HTMLCanvasElement} overlayEl - Overlay canvas element
 * @returns {Array<{x, y}>} Points in overlay coordinate space
 */
export function videoToOverlayPoints(points, videoEl, overlayEl){
  // Ensure video dimensions are ready, use fallback if not
  const vw = videoEl.videoWidth || 1920;
  const vh = videoEl.videoHeight || 1080;
  
  // Handle zero dimensions gracefully
  if (vw === 0 || vh === 0) {
    console.warn('Video dimensions not ready yet');
    return points; // Return original points as fallback
  }
  
  // Get actual display dimensions of overlay (handles device pixel ratio)
  const rect = overlayEl.getBoundingClientRect();
  const ow = rect.width;
  const oh = rect.height;
  
  // Calculate aspect ratios
  const videoAspect = vw / vh;
  const overlayAspect = ow / oh;
  
  // Calculate the visible video rectangle within the overlay
  // This accounts for letterboxing (black bars) when video is object-fit: contain
  let visibleWidth, visibleHeight, offsetX, offsetY;
  
  if (videoAspect > overlayAspect) {
    // Video is wider than overlay - letterboxing on top/bottom
    visibleWidth = ow;
    visibleHeight = ow / videoAspect;
    offsetX = 0;
    offsetY = (oh - visibleHeight) / 2;
  } else {
    // Video is taller than overlay - letterboxing on left/right
    visibleHeight = oh;
    visibleWidth = oh * videoAspect;
    offsetY = 0;
    offsetX = (ow - visibleWidth) / 2;
  }
  
  // Calculate scale from video coordinates to overlay coordinates
  const scaleX = visibleWidth / vw;
  const scaleY = visibleHeight / vh;
  
  // Transform points from video space to overlay space
  // Formula: overlayPoint = videoPoint * scale + offset
  return points.map(p => ({
    x: p.x * scaleX + offsetX,
    y: p.y * scaleY + offsetY
  }));
}

// Calculate visible video rect for other purposes
export function getVisibleVideoRect(videoEl, containerEl) {
  const vw = videoEl.videoWidth || 1920;
  const vh = videoEl.videoHeight || 1080;
  
  if (vw === 0 || vh === 0) return null;
  
  const rect = containerEl.getBoundingClientRect();
  const cw = rect.width;
  const ch = rect.height;
  
  const videoAspect = vw / vh;
  const containerAspect = cw / ch;
  
  let visibleWidth, visibleHeight, offsetX, offsetY;
  
  if (videoAspect > containerAspect) {
    visibleWidth = cw;
    visibleHeight = cw / videoAspect;
    offsetX = 0;
    offsetY = (ch - visibleHeight) / 2;
  } else {
    visibleHeight = ch;
    visibleWidth = ch * videoAspect;
    offsetY = 0;
    offsetX = (cw - visibleWidth) / 2;
  }
  
  return { width: visibleWidth, height: visibleHeight, offsetX, offsetY, scaleX: visibleWidth / vw, scaleY: visibleHeight / vh };
}

// ---- Overlay drawing ----
export function drawOverlay(overlayEl, quad, stableCount, editMode = false, activeCorner = -1, visibleBounds = null, activeEdge = -1){
  const ctx = overlayEl.getContext('2d');
  // Use device pixel ratio for crisp rendering on high-DPI displays
  const dpr = window.devicePixelRatio || 1;
  const rect = overlayEl.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  
  // Only resize canvas if dimensions have changed to avoid unnecessary resets
  const needsResize = overlayEl.width !== w * dpr || overlayEl.height !== h * dpr;
  if (needsResize) {
    overlayEl.width = w * dpr;
    overlayEl.height = h * dpr;
    overlayEl.style.width = w + 'px';
    overlayEl.style.height = h + 'px';
  }
  
  // Clear the canvas (must be done before scaling)
  ctx.setTransform(1, 0, 0, 1, 0, 0); // Reset transform
  ctx.clearRect(0, 0, overlayEl.width, overlayEl.height);
  
  // Apply DPR scaling for coordinate transformation
  ctx.scale(dpr, dpr);
  
  // In edit mode, draw a subtle frame showing the visible video bounds
  // This helps users understand where corners can be positioned
  if (editMode && visibleBounds) {
    ctx.strokeStyle = 'rgba(72, 255, 140, 0.15)';
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 5]);
    ctx.strokeRect(
      visibleBounds.offsetX,
      visibleBounds.offsetY,
      visibleBounds.width,
      visibleBounds.height
    );
    ctx.setLineDash([]);
  }

  if (!quad){
    // Draw guide frame when no document detected
    ctx.strokeStyle = 'rgba(255,255,255,.3)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 4]);
    const pad = Math.min(w,h) * 0.08;
    ctx.strokeRect(pad, pad, w - pad*2, h - pad*2);
    ctx.setLineDash([]);
    return;
  }
  
  const t = Date.now() / 300, pulse = .6 + .4 * Math.sin(t);
  
  // Draw semi-transparent overlay to dim area outside the detection
  // In edit mode, always show dimmed background for better focus
  // In normal mode, only show when document is stable
  if (editMode || (!editMode && stableCount > 10)) {
    ctx.fillStyle = editMode ? 'rgba(0, 0, 0, 0.6)' : 'rgba(0, 0, 0, 0.4)';
    ctx.fillRect(0, 0, w, h);
    
    // Cut out the detected quad area
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 1)';
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  
  // Draw quad outline with enhanced visibility
  // In edit mode with active edge, draw edges individually to highlight the active one
  if (editMode && activeEdge >= 0) {
    // Draw all edges
    for (let i = 0; i < 4; i++) {
      const p1 = quad[i];
      const p2 = quad[(i + 1) % 4];
      const isActive = i === activeEdge;
      
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      
      // Highlight active edge
      ctx.lineWidth = isActive ? 6 : 4;
      ctx.strokeStyle = isActive ? '#fff' : '#48ff8c';
      
      // Shadow for active edge
      if (isActive) {
        ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
        ctx.shadowBlur = 8;
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
        ctx.shadowBlur = 4;
      }
      
      ctx.stroke();
    }
    
    // Reset shadow
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
  } else {
    // Draw normal quad outline
    ctx.lineWidth = editMode ? 4 : 3;
    ctx.strokeStyle = editMode ? '#48ff8c' : (stableCount>15) ? `rgba(72,255,140,${pulse})` : '#fff';
    
    // Add shadow for better visibility on any background
    ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let i=1;i<4;i++) ctx.lineTo(quad[i].x, quad[i].y);
    ctx.closePath();
    ctx.stroke();
    
    // Reset shadow
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
  }

  // Draw corner handles with enhanced visibility
  quad.forEach((p, i) => {
    ctx.beginPath();
    const isActive = editMode && i === activeCorner;
    const radius = editMode ? (isActive ? 20 : 16) : 6;
    
    if (editMode) {
      // Draw larger, more visible handles in edit mode
      // Outer glow for better visibility
      ctx.shadowColor = isActive ? 'rgba(255, 255, 255, 0.9)' : 'rgba(72, 255, 140, 0.7)';
      ctx.shadowBlur = isActive ? 16 : 12;
      ctx.fillStyle = isActive ? '#fff' : '#48ff8c';
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      
      // Reset shadow
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      
      // Add thick border for better visibility and depth
      ctx.strokeStyle = isActive ? '#1b5a34' : '#000';
      ctx.lineWidth = 3;
      ctx.stroke();
      
      // Add animated pulse ring for active corner
      if (isActive) {
        ctx.beginPath();
        const pulseRadius = radius - 5 + Math.sin(t * 2) * 2;
        ctx.arc(p.x, p.y, pulseRadius, 0, Math.PI * 2);
        ctx.strokeStyle = '#48ff8c';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else {
        // Add inner dot for inactive corners
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#000';
        ctx.fill();
      }
      
      // Draw corner number label for better UX
      ctx.fillStyle = isActive ? '#000' : '#fff';
      ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((i + 1).toString(), p.x, p.y);
    } else {
      // Regular detection mode - draw with shadow for visibility
      ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
      ctx.shadowBlur = 3;
      ctx.fillStyle = (stableCount>15) ? `rgba(72,255,140,${pulse})` : '#fff';
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      
      // Add subtle ring
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.4)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  });
}

// Helper to find which corner is being touched/clicked
export function findNearestCorner(quad, x, y, threshold = 60) {
  let nearest = -1;
  let minDist = threshold;
  
  quad.forEach((p, i) => {
    const dist = Math.hypot(p.x - x, p.y - y);
    if (dist < minDist) {
      minDist = dist;
      nearest = i;
    }
  });
  
  return nearest;
}

// Helper to find which edge is being touched/clicked
// Returns edge index (0-3) where edge i connects corner i to corner (i+1)%4
// Edge 0: corner 0 -> 1 (top)
// Edge 1: corner 1 -> 2 (right)
// Edge 2: corner 2 -> 3 (bottom)
// Edge 3: corner 3 -> 0 (left)
export function findNearestEdge(quad, x, y, threshold = 30) {
  let nearest = -1;
  let minDist = threshold;
  
  for (let i = 0; i < 4; i++) {
    const p1 = quad[i];
    const p2 = quad[(i + 1) % 4];
    
    // Calculate distance from point to line segment
    const dist = distanceToLineSegment(x, y, p1.x, p1.y, p2.x, p2.y);
    
    if (dist < minDist) {
      minDist = dist;
      nearest = i;
    }
  }
  
  return nearest;
}

// Calculate perpendicular distance from point (px, py) to line segment (x1, y1) - (x2, y2)
function distanceToLineSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;
  
  if (lengthSquared === 0) {
    // Line segment is actually a point
    return Math.hypot(px - x1, py - y1);
  }
  
  // Calculate projection of point onto line segment (clamped to [0, 1])
  let t = ((px - x1) * dx + (py - y1) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  
  // Find closest point on segment
  const closestX = x1 + t * dx;
  const closestY = y1 + t * dy;
  
  // Return distance to closest point
  return Math.hypot(px - closestX, py - closestY);
}
