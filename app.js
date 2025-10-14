/* eslint-disable no-undef */
(() => {
  /* --------------------------- ELEMENTS --------------------------- */
  const els = {
    video: document.getElementById('video'),
    overlay: document.getElementById('overlay'),
    status: document.getElementById('statusChip'),      // small badge text
    captureBtn: document.getElementById('captureBtn'),  // button
    output: document.getElementById('output')           // <canvas> for result
  };
  if (!els.video || !els.overlay) {
    console.error('Missing #video or #overlay in DOM'); return;
  }

  /* ---------------------------- UTILS ----------------------------- */
  function fitOverlayToCSS() {
    const { overlay } = els;
    const w = overlay.clientWidth || overlay.offsetWidth;
    const h = overlay.clientHeight || overlay.offsetHeight;
    overlay.width = w; overlay.height = h;
  }
  function getVideoViewportRect(videoEl, overlay) {
    const vw = Math.max(1, videoEl.videoWidth);
    const vh = Math.max(1, videoEl.videoHeight);
    const cw = overlay.width, ch = overlay.height;
    const s = Math.min(cw / vw, ch / vh);
    const w = Math.round(vw * s), h = Math.round(vh * s);
    const x = Math.round((cw - w) / 2), y = Math.round((ch - h) / 2);
    return { x, y, w, h, scale: s };
  }
  function detToOverlayPoints(pts, detW, detH, videoEl, overlay) {
    const vp = getVideoViewportRect(videoEl, overlay);
    const sx = (videoEl.videoWidth / detW) * vp.scale;
    const sy = (videoEl.videoHeight / detH) * vp.scale;
    return pts.map(p => ({ x: Math.round(vp.x + p.x * sx), y: Math.round(vp.y + p.y * sy) }));
  }
  function drawPoly(ctx, pts) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath(); ctx.stroke();
  }
  const dist = (a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const polyArea = (pts)=>Math.abs(pts.reduce((s,p,i)=> {
    const j=(i+1)%pts.length; return s + p.x*pts[j].y - pts[j].x*p.y;
  },0)/2);

  /* ----------------------- DETECTOR HELPERS ----------------------- */
  function illumCorrectGray(src){
    const g=new cv.Mat(); cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
    const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
    const bg=new cv.Mat(); cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
    const corr=new cv.Mat(); cv.subtract(g,bg,corr); cv.normalize(corr,corr,0,255,cv.NORM_MINMAX);
    g.delete(); k.delete(); bg.delete(); return corr;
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
  function edgesA(src){
    const corr=illumCorrectGray(src);
    const clahe=new cv.CLAHE(2.0,new cv.Size(8,8));
    const eq=new cv.Mat(); clahe.apply(corr,eq);
    const blur=new cv.Mat(); cv.bilateralFilter(eq,blur,7,75,75);
    const th=autoCanny(blur);
    const e=new cv.Mat(); cv.Canny(blur,e,th.lower,th.upper);
    clahe.delete(); eq.delete(); blur.delete(); corr.delete(); return e;
  }
  function edgesScharr(src){
    const corr=illumCorrectGray(src);
    const gx=new cv.Mat(), gy=new cv.Mat();
    cv.Scharr(corr,gx,cv.CV_16S,1,0); cv.Scharr(corr,gy,cv.CV_16S,0,1);
    const ax=new cv.Mat(), ay=new cv.Mat(); cv.convertScaleAbs(gx,ax); cv.convertScaleAbs(gy,ay);
    const mag=new cv.Mat(); cv.addWeighted(ax,.5,ay,.5,0,mag);
    const edges=new cv.Mat(); cv.threshold(mag,edges,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
    cv.medianBlur(edges,edges,3);
    corr.delete(); gx.delete(); gy.delete(); ax.delete(); ay.delete(); mag.delete(); return edges;
  }
  function maskPolarityLab(src){
    const lab=new cv.Mat(); cv.cvtColor(src,lab,cv.COLOR_RGBA2Lab);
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
    lab.delete(); planes.delete(); L.delete(); k.delete(); bg.delete(); flat.delete(); inv.delete(); kClose.delete(); kOpen.delete();
    return {bright,dark};
  }
  function maskPolarityGray(src){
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
    return {bright,dark};
  }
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
  function quadFromMask(mask){
    const cs=new cv.MatVector(), h=new cv.Mat();
    cv.findContours(mask, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let best=null, bestArea=0;
    for(let i=0;i<cs.size();i++){ const cnt=cs.get(i); const a=cv.contourArea(cnt); if(a>bestArea){ bestArea=a; best=cnt; } }
    if(!best){ cs.delete(); h.delete(); return null; }
    const peri=cv.arcLength(best,true);
    const approx=new cv.Mat(); cv.approxPolyDP(best,approx,0.02*peri,true);
    let quad=null;
    if(approx.rows===4 && cv.isContourConvex(approx)){
      quad=[]; for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); quad.push({x:p[0],y:p[1]}); }
    } else {
      const h2=new cv.Mat(); cv.convexHull(best,h2,false,true);
      const peri2=cv.arcLength(h2,true);
      const a2=new cv.Mat(); cv.approxPolyDP(h2,a2,0.02*peri2,true);
      if(a2.rows===4 && cv.isContourConvex(a2)){
        quad=[]; for(let j=0;j<4;j++){ const p=a2.intPtr(j,0); quad.push({x:p[0],y:p[1]}); }
      } else {
        const r=cv.boundingRect(best);
        quad=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}];
      }
      h2.delete(); a2.delete();
    }
    approx.delete(); cs.delete(); h.delete(); return quad;
  }

  // receipt-friendly gating (used for “Hold steady”)
  function isDocCandidate(quad,imgW,imgH){
    const area=polyArea(quad); const areaRatio=area/(imgW*imgH);
    const wTop=dist(quad[0],quad[1]), wBot=dist(quad[3],quad[2]);
    const hLeft=dist(quad[0],quad[3]), hRight=dist(quad[1],quad[2]);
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

  // Extract corner points from contour (matches opencvjs-document-scanner)
  function getCornerPointsFromContour(contour) {
    const rect = cv.minAreaRect(contour);
    const center = rect.center;
    
    let topLeftPoint = null, topLeftDistance = 0;
    let topRightPoint = null, topRightDistance = 0;
    let bottomLeftPoint = null, bottomLeftDistance = 0;
    let bottomRightPoint = null, bottomRightDistance = 0;
    
    for (let i = 0; i < contour.data32S.length; i += 2) {
      const point = { x: contour.data32S[i], y: contour.data32S[i + 1] };
      const distance = Math.hypot(point.x - center.x, point.y - center.y);
      
      if (point.x < center.x && point.y < center.y) {
        if (distance > topLeftDistance) { topLeftPoint = point; topLeftDistance = distance; }
      } else if (point.x > center.x && point.y < center.y) {
        if (distance > topRightDistance) { topRightPoint = point; topRightDistance = distance; }
      } else if (point.x < center.x && point.y > center.y) {
        if (distance > bottomLeftDistance) { bottomLeftPoint = point; bottomLeftDistance = distance; }
      } else if (point.x > center.x && point.y > center.y) {
        if (distance > bottomRightDistance) { bottomRightPoint = point; bottomRightDistance = distance; }
      }
    }
    
    return [topLeftPoint, topRightPoint, bottomRightPoint, bottomLeftPoint];
  }

  // Simple detection (matches opencvjs-document-scanner approach)
  function detectSimple(srcRGBA) {
    let gray, blur, thresh, contours, hierarchy;
    try {
      gray = new cv.Mat();
      cv.cvtColor(srcRGBA, gray, cv.COLOR_RGBA2GRAY);
      blur = new cv.Mat();
      cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
      thresh = new cv.Mat();
      cv.threshold(blur, thresh, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      contours = new cv.MatVector();
      hierarchy = new cv.Mat();
      cv.findContours(thresh, contours, hierarchy, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE);
      
      let maxArea = 0, maxContourIndex = -1;
      for (let i = 0; i < contours.size(); i++) {
        const contourArea = cv.contourArea(contours.get(i));
        if (contourArea > maxArea) { maxArea = contourArea; maxContourIndex = i; }
      }
      
      let points = null;
      if (maxContourIndex >= 0) {
        const maxContour = contours.get(maxContourIndex);
        points = getCornerPointsFromContour(maxContour);
      }
      return points;
    } catch (e) {
      return null;
    } finally {
      if (gray) gray.delete();
      if (blur) blur.delete();
      if (thresh) thresh.delete();
      if (contours) contours.delete();
      if (hierarchy) hierarchy.delete();
    }
  }

  function findDocumentQuad(srcRGBA){
    // OPTIMIZATION: Using ONLY simple detection (matching opencvjs-document-scanner)
    // Other routes are disabled to improve accuracy and performance
    try {
      const simpleQuad = detectSimple(srcRGBA);
      if (simpleQuad && simpleQuad.every(p => p !== null)) {
        const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
        const tl=simpleQuad.reduce((a,b)=>sum(a)<sum(b)?a:b);
        const br=simpleQuad.reduce((a,b)=>sum(a)>sum(b)?a:b);
        const tr=simpleQuad.reduce((a,b)=>diff(a)>diff(b)?a:b);
        const bl=simpleQuad.reduce((a,b)=>diff(a)<diff(b)?a:b);
        return [tl,tr,br,bl];
      }
    } catch (e) {
      console.warn('Simple detection failed:', e);
    }
    
    /* DISABLED ROUTES (kept for reference)
    const candidates=[];
    // Route A
    try{
      const eA=edgesA(srcRGBA);
      const csA=new cv.MatVector(), hA=new cv.Mat();
      cv.findContours(eA,csA,hA,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
      for(let i=0;i<csA.size();i++){
        const cnt=csA.get(i), peri=cv.arcLength(cnt,true);
        const approx=new cv.Mat(); cv.approxPolyDP(cnt,approx,0.02*peri,true);
        if(approx.rows===4 && cv.isContourConvex(approx)){
          const a=cv.contourArea(approx), pts=[]; for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
          candidates.push({area:a,pts,src:'A'});
        } else {
          const q=hullQuad(cnt); if(q) candidates.push({area:cv.contourArea(cnt),pts:q,src:'A-hull'});
        }
        approx.delete(); cnt.delete();
      }
      eA.delete(); csA.delete(); hA.delete();
    }catch(e){}
    // Route B polarity
    try{
      let masks; try{
        if('COLOR_RGBA2Lab' in cv && Number.isInteger(cv.COLOR_RGBA2Lab)) masks=maskPolarityLab(srcRGBA);
        else masks=maskPolarityGray(srcRGBA);
      }catch{ masks=maskPolarityGray(srcRGBA); }
      const qb=quadFromMask(masks.bright); const qd=quadFromMask(masks.dark);
      if(qb) candidates.push({area:polyArea(qb),pts:qb,src:'B-bright'});
      if(qd) candidates.push({area:polyArea(qd),pts:qd,src:'B-dark'});
      masks.bright.delete(); masks.dark.delete();
    }catch(e){}
    // Route C Scharr
    try{
      const eC=edgesScharr(srcRGBA);
      const csC=new cv.MatVector(), hC=new cv.Mat();
      cv.findContours(eC,csC,hC,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
      for(let i=0;i<csC.size();i++){
        const cnt=csC.get(i); const q=hullQuad(cnt); if(q) candidates.push({area:cv.contourArea(cnt),pts:q,src:'C-scharr'}); cnt.delete();
      }
      eC.delete(); csC.delete(); hC.delete();
    }catch(e){}
    // Best or fallback
    if(candidates.length){
      candidates.sort((a,b)=>b.area-a.area);
      const q=candidates[0].pts;
      const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
      const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
      const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
      const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
      const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
      return [tl,tr,br,bl];
    }
    // grayscale blob fallback
    try{
      const g=illumCorrectGray(srcRGBA);
      const bin=new cv.Mat(); cv.threshold(g,bin,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
      const k1=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(13,13));
      const k2=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(7,7));
      cv.morphologyEx(bin,bin,cv.MORPH_CLOSE,k1); cv.morphologyEx(bin,bin,cv.MORPH_OPEN,k2);
      const q=quadFromMask(bin); g.delete(); bin.delete(); k1.delete(); k2.delete();
      if(q){
        const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
        const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
        const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
        const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
        const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
        return [tl,tr,br,bl];
      }
    }catch(e){}
    */ 
    
    // center box fallback
    const W=srcRGBA.cols, H=srcRGBA.rows, s=0.7;
    const w=Math.round(W*s), h=Math.round(H*s);
    const x=Math.round((W-w)/2), y=Math.round((H-h)/2);
    return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
  }

  /* ------------------------- CAMERA + LOOP ------------------------ */
  let detCanvas, detCtx, animId = 0;
  let stableCount = 0;

  async function startCamera() {
    fitOverlayToCSS();
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    els.video.srcObject = s;
    await els.video.play();
    if (!detCanvas) {
      detCanvas = document.createElement('canvas');
      detCtx = detCanvas.getContext('2d', { willReadFrequently: true });
    }
    loop();
  }

  function loop() {
    animId = requestAnimationFrame(loop);
    if (!window.__cvReady || els.video.readyState < 2) return;

    // detection canvas size (~1280 long side)
    const vw = els.video.videoWidth, vh = els.video.videoHeight;
    const scale = 1280 / Math.max(vw, vh);
    const detW = Math.max(320, Math.round(vw * scale));
    const detH = Math.max(320, Math.round(vh * scale));
    detCanvas.width = detW; detCanvas.height = detH;

    // draw frame
    detCtx.drawImage(els.video, 0, 0, detW, detH);

    // read Mat + detect
    const src = cv.imread(detCanvas);
    const quadDet = findDocumentQuad(src); // NEVER null
    src.delete();

    // gate (for UI “Hold steady…”)
    const gate = isDocCandidate(quadDet, detW, detH);
    stableCount = gate.ok ? Math.min(stableCount + 1, 30) : 0;

    // overlay draw
    fitOverlayToCSS();
    const ctx = els.overlay.getContext('2d');
    ctx.clearRect(0, 0, els.overlay.width, els.overlay.height);
    const overlayQuad = detToOverlayPoints(quadDet, detW, detH, els.video, els.overlay);

    // candidate (dashed yellow)
    ctx.setLineDash([6,6]); ctx.lineWidth = 2; ctx.strokeStyle = '#FFC107';
    drawPoly(ctx, overlayQuad); ctx.setLineDash([]);

    // accepted (solid white + dots) when gate ok
    if (gate.ok) {
      ctx.lineWidth = 3; ctx.strokeStyle = '#FFF'; drawPoly(ctx, overlayQuad);
      overlayQuad.forEach(p => { ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI*2); ctx.fillStyle='#FFF'; ctx.fill(); });
    }

    if (els.status) els.status.textContent = gate.ok ? 'Hold steady…' : (gate.reason || 'Center document');
    // expose latest quad for capture
    window.__lastDetQuad = quadDet;
  }

  /* ---------------------------- CAPTURE --------------------------- */
  async function capture() {
    if (!window.__lastDetQuad) return;
    // Warp using the detection-space quad and detCanvas image
    const q = window.__lastDetQuad;
    const detMat = cv.imread(detCanvas);

    const dstW = Math.round(Math.max(dist(q[0],q[1]), dist(q[3],q[2])));
    const dstH = Math.round(Math.max(dist(q[0],q[3]), dist(q[1],q[2])));
    const dstMat = new cv.Mat(dstH, dstW, cv.CV_8UC4);

    const srcTri = cv.matFromArray(4,1,cv.CV_32FC2, [q[0].x,q[0].y, q[1].x,q[1].y, q[2].x,q[2].y, q[3].x,q[3].y]);
    const dstTri = cv.matFromArray(4,1,cv.CV_32FC2, [0,0, dstW,0, dstW,dstH, 0,dstH]);

    const M = cv.getPerspectiveTransform(srcTri, dstTri);
    cv.warpPerspective(detMat, dstMat, M, new cv.Size(dstW, dstH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);

    if (els.output) { els.output.width = dstW; els.output.height = dstH; cv.imshow(els.output, dstMat); }

    detMat.delete(); dstMat.delete(); srcTri.delete(); dstTri.delete(); M.delete();
  }

  /* ---------------------------- WIRING ---------------------------- */
  window.addEventListener('resize', fitOverlayToCSS);
  if (els.captureBtn) els.captureBtn.addEventListener('click', capture);

  // Start when cv is ready and camera permission granted
  (async function init(){
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia not supported');
      // wait cv ready (but don’t block camera UI)
      const waitCv = () => new Promise(res => {
        if (window.__cvReady) return res();
        const t = setInterval(()=>{ if (window.__cvReady){ clearInterval(t); res(); }}, 50);
      });
      await startCamera(); await waitCv();
    } catch (e) {
      console.error(e); if (els.status) els.status.textContent = 'Camera error';
    }
  })();
})();
