// app.js — stabilized scanner with robust light-BG detector, OCR, filters, ESRGAN SR

// ------- Elements -------
const els = {
  cam: document.getElementById('cam'),
  overlay: document.getElementById('overlay'),
  status: document.getElementById('status'),
  btnCapture: document.getElementById('btnCapture'),
  btnTorch: document.getElementById('btnTorch'),
  btnAuto: document.getElementById('btnAuto'),
  btnOcr: document.getElementById('btnOcr'),
  sheet: document.getElementById('sheet'),
  preview: document.getElementById('preview'),
  btnRetake: document.getElementById('btnRetake'),
  btnSave: document.getElementById('btnSave'),
  btnAdjust: document.getElementById('btnAdjust'),
  btnApply: document.getElementById('btnApply'),
  flash: document.getElementById('flash'),
  backdrop: document.getElementById('backdrop'),
  callout: document.getElementById('callout'),
  calloutText: document.getElementById('calloutText'),
  fOriginal: document.getElementById('fOriginal'),
  fGray: document.getElementById('fGray'),
  fBinarize: document.getElementById('fBinarize'),
  optEnhance: document.getElementById('optEnhance'),
  optShadow: document.getElementById('optShadow'),
  optHiRes: document.getElementById('optHiRes'),
  optSR: document.getElementById('optSR'),
  ocrText: document.getElementById('ocrText'),
};

let stream=null, track=null, detectorRunning=false;
let lastQuad=null, stableCount=0, autoMode=false, croppedCanvas=null;

// detection scaling + smoothing/lock
let detScale = { sx: 1, sy: 1 };
let smoothQuad = null;
const SMOOTH_ALPHA = 0.18;
let lockActive = false;
let lockFrames = 0;
const LOCK_HYST = 18;
let MAX_STEP_PX = 8; // tighten to 6 if you still see jitter

// edit mode
let editMode=false, editQuad=null, dragIdx=-1;
let tWorker=null;
let filterMode='original';

// reusable detection canvas
const detCanvas = document.createElement('canvas');
const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });

function setFilter(mode){
  filterMode=mode;
  [els.fOriginal, els.fGray, els.fBinarize].forEach(b=>b&&b.classList.remove('primary'));
  ({original:els.fOriginal, gray:els.fGray, binary:els.fBinarize}[mode])?.classList.add('primary');
  renderPreview();
}

// ------------ Camera ------------
async function initCamera(){
  if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    els.status.textContent='Camera API not available.'; throw new Error('getUserMedia not supported');
  }
  const insecure = location.protocol!=='https:' && location.hostname!=='localhost' && location.hostname!=='127.0.0.1';
  if(insecure) els.status.textContent='Use HTTPS or localhost for camera.';

  async function tryStream(c){ try{ return await navigator.mediaDevices.getUserMedia(c); }catch(e){ console.warn('getUserMedia failed', c, e); return null; } }

  let s = await tryStream({ video:{ facingMode:{ideal:'environment'}, width:{ideal:1920}, height:{ideal:1080} }, audio:false });
  if(!s){
    const probe = await tryStream({video:true, audio:false});
    if(probe){
      probe.getVideoTracks().forEach(t=>t.stop());
      const devs = await navigator.mediaDevices.enumerateDevices();
      const vids = devs.filter(d=>d.kind==='videoinput');
      const rear = vids.find(d=>/back|rear|environment/i.test(d.label)) || vids[vids.length-1];
      if(rear) s = await tryStream({ video:{ deviceId:{ exact: rear.deviceId } }, audio:false });
    }
  }
  if(!s) s = await tryStream({ video:true, audio:false });
  if(!s){ els.status.textContent='Failed to access camera.'; throw new Error('camera'); }

  els.cam.srcObject=s; els.cam.setAttribute('playsinline',''); els.cam.setAttribute('autoplay',''); els.cam.muted=true;
  try{ await els.cam.play(); }catch(e){}
  stream=s; track=s.getVideoTracks()[0]; els.status.textContent='Camera ready';
}

// ------------ Overlay ------------
function drawOverlay(quad){
  const ctx=els.overlay.getContext('2d');
  const w=els.overlay.width = els.overlay.clientWidth;
  const h=els.overlay.height = els.overlay.clientHeight;
  ctx.clearRect(0,0,w,h);
  if(!quad){
    ctx.strokeStyle='rgba(255,255,255,.25)'; ctx.lineWidth=2;
    const pad=Math.min(w,h)*0.08; ctx.strokeRect(pad,pad,w-pad*2,h-pad*2); return;
  }
  const t=Date.now()/300, pulse=.6+.4*Math.sin(t);
  ctx.lineWidth=3; ctx.strokeStyle= (stableCount>15)?`rgba(72,255,140,${pulse})`:'#fff';
  ctx.beginPath(); ctx.moveTo(quad[0].x,quad[0].y); for(let i=1;i<4;i++) ctx.lineTo(quad[i].x,quad[i].y); ctx.closePath(); ctx.stroke();
  ctx.fillStyle=(stableCount>15)?`rgba(72,255,140,${pulse})`:'#fff';
  quad.forEach(p=>{ ctx.beginPath(); ctx.arc(p.x,p.y,5,0,Math.PI*2); ctx.fill(); });
}
function videoToOverlayPoints(points){
  const vw=els.cam.videoWidth,vh=els.cam.videoHeight,ow=els.overlay.clientWidth,oh=els.overlay.clientHeight;
  const va=vw/vh, oa=ow/oh; let sx,sy,dx,dy;
  if(va>oa){ sx=ow/vw; sy=sx; dy=(oh-vh*sy)/2; dx=0; } else { sy=oh/vh; sx=sy; dx=(ow-vw*sx)/2; dy=0; }
  return points.map(p=>({x:p.x*sx+dx,y:p.y*sy+dy}));
}

// ------------ Detection helpers ------------
function polyArea(pts){ let a=0; for(let i=0;i<pts.length;i++){ const j=(i+1)%pts.length; a+=pts[i].x*pts[j].y - pts[j].x*pts[i].y; } return Math.abs(a/2); }
function bboxFromQuad(q){ const xs=q.map(p=>p.x), ys=q.map(p=>p.y); return {x0:Math.min(...xs), y0:Math.min(...ys), x1:Math.max(...xs), y1:Math.max(...ys)}; }
function iouBox(a,b){ const ix0=Math.max(a.x0,b.x0),iy0=Math.max(a.y0,b.y0),ix1=Math.min(a.x1,b.x1),iy1=Math.min(a.y1,b.y1);
  const iw=Math.max(0,ix1-ix0), ih=Math.max(0,iy1-iy0), inter=iw*ih; const areaA=(a.x1-a.x0)*(a.y1-a.y0), areaB=(b.x1-b.x0)*(b.y1-b.y0);
  return inter/Math.max(1,areaA+areaB-inter); }
function capCornerStep(prev,next,maxStep){ const dx=next.x-prev.x, dy=next.y-prev.y; const d=Math.hypot(dx,dy); if(d<=maxStep) return next; const s=maxStep/d; return {x:prev.x+dx*s,y:prev.y+dy*s}; }

// --- Light-background edge pipeline & routes ---
function autoCanny(gray){
  const hist = new cv.Mat(), mask = new cv.Mat();
  cv.calcHist(gray,[0],mask,hist,[256],[0,256]);
  let total=gray.rows*gray.cols, s=0, med=0;
  for (let i=0;i<256;i++){ s+=hist.data32F[i]; if(s>=total/2){ med=i; break; } }
  hist.delete(); mask.delete();
  const sigma=.33;
  return {lower:Math.max(0,(1-sigma)*med), upper:Math.min(255,(1+sigma)*med)};
}
function illumCorrectGray(srcRGBA){
  const g=new cv.Mat(); cv.cvtColor(srcRGBA,g,cv.COLOR_RGBA2GRAY);
  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31)); // try 25/31/35 if needed
  const bg=new cv.Mat(); cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
  const corr=new cv.Mat(); cv.subtract(g,bg,corr); cv.normalize(corr,corr,0,255,cv.NORM_MINMAX);
  g.delete(); k.delete(); bg.delete();
  return corr; // CV_8U 1ch
}
function edgesA(srcRGBA){
  const corr = illumCorrectGray(srcRGBA);
  const clahe = new cv.CLAHE(2.0,new cv.Size(8,8));
  const eq = new cv.Mat(); clahe.apply(corr,eq);
  const blur = new cv.Mat(); cv.bilateralFilter(eq,blur,7,75,75);
  const t = autoCanny(blur);
  const e = new cv.Mat(); cv.Canny(blur,e,t.lower,t.upper);
  clahe.delete(); eq.delete(); blur.delete(); corr.delete();
  return e;
}
function maskB(srcRGBA){
  const corr = illumCorrectGray(srcRGBA);
  const inv = new cv.Mat(); cv.bitwise_not(corr,inv);
  const bin = new cv.Mat();
  cv.adaptiveThreshold(inv,bin,255,cv.ADAPTIVE_THRESH_GAUSSIAN_C,cv.THRESH_BINARY,31,5);
  const kClose=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(9,9));
  cv.morphologyEx(bin,bin,cv.MORPH_CLOSE,kClose);
  const kOpen =cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(5,5));
  cv.morphologyEx(bin,bin,cv.MORPH_OPEN,kOpen);
  corr.delete(); inv.delete(); kClose.delete(); kOpen.delete();
  return bin;
}
function hullQuad(cnt){
  const hull = new cv.Mat();
  cv.convexHull(cnt, hull, false, true); // return points
  const peri = cv.arcLength(hull, true);
  const approx = new cv.Mat();
  cv.approxPolyDP(hull, approx, 0.02*peri, true); // 0.02–0.03 for pale scenes
  let quad = null;
  if (approx.rows >= 4){
    const pts=[]; for(let j=0;j<approx.rows;j++){ const p=approx.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
    const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
    const tl=pts.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=pts.reduce((a,b)=>sum(a)>sum(b)?a:b);
    const tr=pts.reduce((a,b)=>diff(a)>diff(b)?a:b);
    const bl=pts.reduce((a,b)=>diff(a)<diff(b)?a:b);
    quad=[tl,tr,br,bl];
  }
  hull.delete(); approx.delete();
  return quad;
}
function docBrightnessScore(srcRGBA, quad){
  const mask = new cv.Mat.zeros(srcRGBA.rows, srcRGBA.cols, cv.CV_8U);
  const poly = cv.matFromArray(4,1,cv.CV_32SC2, quad.flatMap(p=>[p.x,p.y]));
  cv.fillPoly(mask, [poly], new cv.Scalar(255));
  const gray = new cv.Mat(); cv.cvtColor(srcRGBA, gray, cv.COLOR_RGBA2GRAY);
  const meanIn = cv.mean(gray, mask)[0];
  const border = new cv.Mat();
  const k = cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(25,25));
  cv.dilate(mask, border, k); cv.bitwise_not(border, border);
  const meanOut = cv.mean(gray, border)[0];
  mask.delete(); poly.delete(); gray.delete(); border.delete(); k.delete();
  return Math.abs(meanIn - meanOut);
}

// main detector (Route A + Route B + hull fallback)
function findDocumentQuad(src){
  // Route A: edges
  const eA = edgesA(src);
  const csA=new cv.MatVector(), hA=new cv.Mat();
  cv.findContours(eA, csA, hA, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let cands=[];

  for(let i=0;i<csA.size();i++){
    const cnt=csA.get(i);
    const peri=cv.arcLength(cnt,true);
    const approx=new cv.Mat();
    cv.approxPolyDP(cnt,approx,0.015*peri,true);
    if(approx.rows===4 && cv.isContourConvex(approx)){
      const area=cv.contourArea(approx);
      const pts=[]; for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
      cands.push({area, pts, src:'A'});
    }else{
      const quad=hullQuad(cnt);
      if(quad){ cands.push({ area: cv.contourArea(cnt), pts: quad, src:'A-hull' }); }
    }
    approx.delete(); cnt.delete();
  }
  hA.delete(); eA.delete(); csA.delete();

  // Route B: adaptive mask
  const mB = maskB(src);
  const csB=new cv.MatVector(), hB=new cv.Mat();
  cv.findContours(mB, csB, hB, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  for(let i=0;i<csB.size();i++){
    const cnt=csB.get(i);
    const quad=hullQuad(cnt);
    if(quad){ cands.push({ area: cv.contourArea(cnt), pts: quad, src:'B' }); }
    cnt.delete();
  }
  hB.delete(); mB.delete(); csB.delete();

  if(cands.length){
    cands = cands.sort((a,b)=>b.area-a.area).slice(0,4);
    cands.forEach(c => { c.score = c.area + 500 * docBrightnessScore(src, c.pts); });
    cands.sort((a,b)=>b.score-a.score);
    const q=cands[0].pts;
    const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
    const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
    const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
    const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
    return [tl,tr,br,bl];
  }
  return null; // no candidate
}

function isDocCandidate(quad,imgW,imgH){
  const area=polyArea(quad); const areaRatio=area/(imgW*imgH);
  const wTop=Math.hypot(quad[1].x-quad[0].x,quad[1].y-quad[0].y);
  const wBot=Math.hypot(quad[2].x-quad[3].x,quad[2].y-quad[3].y);
  const hLeft=Math.hypot(quad[3].x-quad[0].x,quad[3].y-quad[0].y);
  const hRight=Math.hypot(quad[2].x-quad[1].x,quad[2].y-quad[1].y);
  const w=Math.max(wTop,wBot), h=Math.max(hLeft,hRight);
  const ar=w/Math.max(1,h);
  const hFrac=h/imgH;

  // Relaxed for tall receipts
  if(hFrac < 0.45 && areaRatio < 0.16) return {ok:false,reason:'Move closer'};
  if(hFrac >= 0.45 && areaRatio < 0.10) return {ok:false,reason:'Move closer'};
  if(ar < 0.30 || ar > 2.6) return {ok:false,reason:'Adjust angle'};

  const inner={x0:imgW*0.10,y0:imgH*0.10,x1:imgW*0.90,y1:imgH*0.90};
  const centered=quad.some(p=>p.x>=inner.x0&&p.x<=inner.x1&&p.y>=inner.y0&&p.y<=inner.y1);
  if(!centered) return {ok:false,reason:'Center document'};
  return {ok:true,reason:'Hold steady…'};
}

// ------------ Main loop ------------
function loop(){
  if(!detectorRunning) return;
  if(els.cam.readyState<2){ requestAnimationFrame(loop); return; }

  const vw=els.cam.videoWidth, vh=els.cam.videoHeight;
  const maxDim=1280; const scale=Math.min(1, maxDim/Math.max(vw,vh));
  const dw=Math.round(vw*scale), dh=Math.round(vh*scale);
  detScale = { sx: vw/dw, sy: vh/dh };

  detCanvas.width=dw; detCanvas.height=dh;
  detCtx.drawImage(els.cam,0,0,dw,dh);
  let src=cv.imread(detCanvas);
  const quad=findDocumentQuad(src);
  const imgW=dw, imgH=dh;

  if(quad){
    const cand=isDocCandidate(quad,imgW,imgH);

    if(!smoothQuad){ smoothQuad=quad.map(p=>({x:p.x,y:p.y})); }
    else{
      for(let i=0;i<4;i++){
        const target={ x: smoothQuad[i].x*(1-SMOOTH_ALPHA)+quad[i].x*SMOOTH_ALPHA,
                       y: smoothQuad[i].y*(1-SMOOTH_ALPHA)+quad[i].y*SMOOTH_ALPHA };
        smoothQuad[i]=capCornerStep(smoothQuad[i], target, MAX_STEP_PX);
      }
    }

    // map detection → video → overlay
    const overlayQuad = videoToOverlayPoints(
      smoothQuad.map(p => ({ x: p.x * detScale.sx, y: p.y * detScale.sy }))
    );
    drawOverlay(overlayQuad);

    const same = lastQuad ? iouBox(bboxFromQuad(lastQuad), bboxFromQuad(quad)) > 0.85 : false;
    lockFrames = same ? Math.min(lockFrames+1,60) : Math.max(lockFrames-1,0);
    lockActive = lockFrames > LOCK_HYST;
    stableCount = (cand.ok && lockActive) ? Math.min(stableCount+1,60) : 0;
    lastQuad=quad;

    if(els.callout && els.calloutText){ els.callout.hidden=false; els.calloutText.textContent = cand.ok ? 'Hold steady…' : cand.reason; }

    if(autoMode && cand.ok && lockActive && stableCount>15){
      const scaled = smoothQuad.map(p=>({x:p.x*detScale.sx, y:p.y*detScale.sy}));
      captureWithQuad(scaled); stableCount=0;
    }
  } else {
    drawOverlay(null); stableCount=0; lastQuad=null; smoothQuad=null; lockActive=false; lockFrames=0;
    if(els.callout) els.callout.hidden=true;
  }
  src.delete();
  requestAnimationFrame(loop);
}

// ------------ Capture / render ------------
async function captureWithQuad(quad){
  if(els.flash){ els.flash.classList.add('show'); els.flash.hidden=false; setTimeout(()=>{ els.flash.classList.remove('show'); els.flash.hidden=true; },150); }
  if(navigator.vibrate) try{ navigator.vibrate(30); }catch(e){}

  const vw=els.cam.videoWidth, vh=els.cam.videoHeight;
  const srcCanvas=document.createElement('canvas'); srcCanvas.width=vw; srcCanvas.height=vh;
  const sctx=srcCanvas.getContext('2d',{willReadFrequently:true}); sctx.drawImage(els.cam,0,0,vw,vh);

  if(!quad){
    croppedCanvas=srcCanvas;
  } else {
    const wTop=Math.hypot(quad[1].x-quad[0].x, quad[1].y-quad[0].y);
    const wBot=Math.hypot(quad[2].x-quad[3].x, quad[2].y-quad[3].y);
    const hLeft=Math.hypot(quad[3].x-quad[0].x, quad[3].y-quad[0].y);
    const hRight=Math.hypot(quad[2].x-quad[1].x, quad[2].y-quad[1].y);
    const dstW=Math.round(Math.max(wTop,wBot)), dstH=Math.round(Math.max(hLeft,hRight));
    const dstCanvas=document.createElement('canvas'); dstCanvas.width=dstW; dstCanvas.height=dstH;

    const srcMat=cv.imread(srcCanvas); const dstMat=new cv.Mat();
    const srcPts=cv.matFromArray(4,1,cv.CV_32FC2,[quad[0].x,quad[0].y, quad[1].x,quad[1].y, quad[2].x,quad[2].y, quad[3].x,quad[3].y]);
    const dstPts=cv.matFromArray(4,1,cv.CV_32FC2,[0,0, dstW,0, dstW,dstH, 0,dstH]);
    const M=cv.getPerspectiveTransform(srcPts,dstPts);
    cv.warpPerspective(srcMat,dstMat,M,new cv.Size(dstW,dstH));
    cv.imshow(dstCanvas,dstMat);
    srcMat.delete(); dstMat.delete(); srcPts.delete(); dstPts.delete(); M.delete();
    croppedCanvas=dstCanvas;
  }

  if(els.optHiRes && !els.optHiRes.checked){
    const maxEdge=1600; const s=Math.min(1, maxEdge/Math.max(croppedCanvas.width,croppedCanvas.height));
    if(s<1){ const d=document.createElement('canvas'); d.width=Math.round(croppedCanvas.width*s); d.height=Math.round(croppedCanvas.height*s);
      const c=d.getContext('2d'); c.imageSmoothingEnabled=true; c.imageSmoothingQuality='high'; c.drawImage(croppedCanvas,0,0,d.width,d.height); croppedCanvas=d; }
  }

  if(els.optEnhance && els.optEnhance.checked){ try{ croppedCanvas=enhanceAuto(croppedCanvas);}catch(e){console.warn(e);} }
  if(els.optShadow && els.optShadow.checked){ try{ croppedCanvas=removeShadow(croppedCanvas);}catch(e){console.warn(e);} }
  if(els.optSR && els.optSR.checked){ try{ croppedCanvas=await superRes2x(croppedCanvas);}catch(e){console.warn('SR failed',e);} }

  els.preview.width=croppedCanvas.width; els.preview.height=croppedCanvas.height; renderPreview();
  els.sheet.hidden=false; if(els.backdrop) els.backdrop.hidden=false;
}

function renderPreview(){
  if(!croppedCanvas) return;
  const ctx=els.preview.getContext('2d'); ctx.clearRect(0,0,els.preview.width,els.preview.height);
  if(filterMode==='original'){ ctx.drawImage(croppedCanvas,0,0,els.preview.width,els.preview.height); return; }
  const src=cv.imread(croppedCanvas);
  if(filterMode==='gray'){
    const gray=new cv.Mat(); cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
    const rgba=new cv.Mat(); cv.cvtColor(gray,rgba,cv.COLOR_GRAY2RGBA); cv.imshow(els.preview, rgba);
    src.delete(); gray.delete(); rgba.delete();
  } else if(filterMode==='binary'){
    const gray=new cv.Mat(); cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
    const bin=new cv.Mat(); cv.adaptiveThreshold(gray,bin,255,cv.ADAPTIVE_THRESH_GAUSSIAN_C,cv.THRESH_BINARY,21,10);
    const rgba=new cv.Mat(); cv.cvtColor(bin,rgba,cv.COLOR_GRAY2RGBA); cv.imshow(els.preview, rgba);
    src.delete(); gray.delete(); bin.delete(); rgba.delete();
  }
}

// ------------ Enhance & Shadow ------------
function enhanceAuto(canvas){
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
function removeShadow(canvas){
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

// ------------ ESRGAN (TFJS) ------------
const ESRGAN_MODEL_URL = window.ESRGAN_MODEL_URL || "";
let esrganModel=null, esrganScale=2;
async function loadEsrgan(){ if(!ESRGAN_MODEL_URL) return null; if(!window.tf) throw new Error('TFJS not loaded');
  if(esrganModel) return esrganModel; try{ esrganModel=await tf.loadGraphModel(ESRGAN_MODEL_URL); esrganScale=2; return esrganModel; }catch(e){ console.warn('ESRGAN load failed',e); return null; } }
async function esrganUpscaleCanvas(canvas,tile=256,overlap=16){
  const model=await loadEsrgan(); if(!model) throw new Error('no model');
  await tf.nextFrame(); const srcW=canvas.width, srcH=canvas.height;
  const out=document.createElement('canvas'); out.width=srcW*esrganScale; out.height=srcH*esrganScale; const ctx=out.getContext('2d');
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
async function superRes2x(canvas){
  try{ const model=await loadEsrgan(); if(model){ const up=await esrganUpscaleCanvas(canvas,256,16); return unsharpCanvas(up,0.8,0.25);} }catch(e){ console.warn('ESRGAN failed',e); }
  try{ if(window.tf){ const t=tf.browser.fromPixels(canvas); const r=tf.image.resizeBilinear(t,[canvas.height*2,canvas.width*2],true);
    const px=await tf.browser.toPixels(r); const dst=document.createElement('canvas'); dst.width=canvas.width*2; dst.height=canvas.height*2;
    dst.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px),dst.width,dst.height),0,0); t.dispose(); r.dispose(); return unsharpCanvas(dst,1.0,0.35);} }catch(e){}
  const dst=document.createElement('canvas'); dst.width=canvas.width*2; dst.height=canvas.height*2; const ctx=dst.getContext('2d'); ctx.imageSmoothingEnabled=true; ctx.imageSmoothingQuality='high'; ctx.drawImage(canvas,0,0,dst.width,dst.height); return unsharpCanvas(dst,1.0,0.35);
}

// ------------ Adjust mode ------------
function drawEditOverlay(){ const ctx=els.preview.getContext('2d'); ctx.clearRect(0,0,els.preview.width,els.preview.height); renderPreview();
  if(!editQuad) return; ctx.lineWidth=2; ctx.strokeStyle='#00e5ff'; ctx.beginPath(); ctx.moveTo(editQuad[0].x,editQuad[0].y); for(let i=1;i<4;i++) ctx.lineTo(editQuad[i].x,editQuad[i].y); ctx.closePath(); ctx.stroke(); ctx.fillStyle='#00e5ff'; editQuad.forEach(p=>{ ctx.beginPath(); ctx.arc(p.x,p.y,6,0,Math.PI*2); ctx.fill(); }); }
function toPreviewQuadFromCrop(){ return [{x:0,y:0},{x:els.preview.width,y:0},{x:els.preview.width,y:els.preview.height},{x:0,y:els.preview.height}]; }
function previewPointFromEvent(ev){ const r=els.preview.getBoundingClientRect(); const x=(ev.touches?ev.touches[0].clientX:ev.clientX)-r.left; const y=(ev.touches?ev.touches[0].clientY:ev.clientY)-r.top; return {x,y}; }
function onPreviewDown(ev){ if(!editMode||!editQuad) return; const p=previewPointFromEvent(ev); const hitR=14; dragIdx=editQuad.findIndex(pt=>Math.hypot(pt.x-p.x,pt.y-p.y)<=hitR); if(dragIdx>=0) ev.preventDefault(); }
function onPreviewMove(ev){ if(!editMode||dragIdx<0) return; const p=previewPointFromEvent(ev); editQuad[dragIdx]=p; ev.preventDefault(); drawEditOverlay(); }
function onPreviewUp(){ dragIdx=-1; }
function bindPreviewDrag(){ els.preview.addEventListener('mousedown',onPreviewDown); window.addEventListener('mousemove',onPreviewMove); window.addEventListener('mouseup',onPreviewUp);
  els.preview.addEventListener('touchstart',onPreviewDown,{passive:false}); window.addEventListener('touchmove',onPreviewMove,{passive:false}); window.addEventListener('touchend',onPreviewUp); }

async function applyAdjustedWarp(){
  const sx=croppedCanvas.width/els.preview.width, sy=croppedCanvas.height/els.preview.height;
  const srcMat=cv.imread(croppedCanvas);
  const dstW=Math.round(Math.max(Math.hypot(editQuad[1].x-editQuad[0].x,editQuad[1].y-editQuad[0].y), Math.hypot(editQuad[2].x-editQuad[3].x,editQuad[2].y-editQuad[3].y)));
  const dstH=Math.round(Math.max(Math.hypot(editQuad[3].x-editQuad[0].x,editQuad[3].y-editQuad[0].y), Math.hypot(editQuad[2].x-editQuad[1].x,editQuad[2].y-editQuad[1].y)));
  const dstCanvas=document.createElement('canvas'); dstCanvas.width=Math.max(1,dstW); dstCanvas.height=Math.max(1,dstH);
  const srcPts=cv.matFromArray(4,1,cv.CV_32FC2,[ editQuad[0].x*sx,editQuad[0].y*sy, editQuad[1].x*sx,editQuad[1].y*sy, editQuad[2].x*sx,editQuad[2].y*sy, editQuad[3].x*sx,editQuad[3].y*sy ]);
  const dstPts=cv.matFromArray(4,1,cv.CV_32FC2,[ 0,0, dstW,0, dstW,dstH, 0,dstH ]);
  const dstMat=new cv.Mat(); const M=cv.getPerspectiveTransform(srcPts,dstPts);
  cv.warpPerspective(srcMat,dstMat,M,new cv.Size(dstW,dstH)); cv.imshow(dstCanvas,dstMat); croppedCanvas=dstCanvas;
  if(els.optHiRes && !els.optHiRes.checked){ const maxEdge=1600; const s=Math.min(1,maxEdge/Math.max(croppedCanvas.width,croppedCanvas.height));
    if(s<1){ const d=document.createElement('canvas'); d.width=Math.round(croppedCanvas.width*s); d.height=Math.round(croppedCanvas.height*s); const c=d.getContext('2d'); c.imageSmoothingEnabled=true; c.imageSmoothingQuality='high'; c.drawImage(croppedCanvas,0,0,d.width,d.height); croppedCanvas=d; } }
  if(els.optEnhance && els.optEnhance.checked){ try{ croppedCanvas=enhanceAuto(croppedCanvas);}catch(e){} }
  if(els.optShadow && els.optShadow.checked){ try{ croppedCanvas=removeShadow(croppedCanvas);}catch(e){} }
  if(els.optSR && els.optSR.checked){ try{ croppedCanvas=await superRes2x(croppedCanvas);}catch(e){} }
  els.preview.width=croppedCanvas.width; els.preview.height=croppedCanvas.height; renderPreview();
  srcMat.delete(); dstMat.delete(); srcPts.delete(); dstPts.delete(); M.delete();
}

// ------------ OCR / Torch / Save ------------
async function runOcr(){
  if(!croppedCanvas) return;
  try{
    els.status.textContent = tWorker ? 'OCR recognizing…' : 'OCR loading…';
    if(!tWorker){ tWorker = await Tesseract.createWorker('eng', 1); await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' }); }
    const { data:{ text } } = await tWorker.recognize(croppedCanvas);
    els.ocrText.value = text.trim(); els.status.textContent='OCR done';
  }catch(e){ console.error(e); els.status.textContent='OCR error'; }
}
async function toggleTorch(){
  try{ if(!track) return; const caps=track.getCapabilities?.(); if(!caps||!caps.torch){ els.status.textContent='Torch not supported'; return; }
    const settings=track.getSettings(); const on=settings.torch===true; await track.applyConstraints({ advanced:[{ torch:!on }] }); els.status.textContent='Torch: '+(!on?'On':'Off'); }catch(e){ console.warn(e); els.status.textContent='Torch toggle failed'; }
}
function saveJpg(){ if(!croppedCanvas) return; const a=document.createElement('a'); a.download='scan.jpg'; a.href=croppedCanvas.toDataURL('image/jpeg',0.9); a.click(); if(els.backdrop) els.backdrop.hidden=true; }

// ------------ Wire & Boot ------------
function wire(){
  els.btnCapture.addEventListener('click', ()=>{
    const q = smoothQuad ? smoothQuad.map(p=>({x:p.x*detScale.sx, y:p.y*detScale.sy})) : lastQuad;
    captureWithQuad(q);
  });
  els.btnRetake.addEventListener('click', ()=>{ els.sheet.hidden=true; if(els.backdrop) els.backdrop.hidden=true; });
  els.btnSave.addEventListener('click', saveJpg);
  els.btnTorch.addEventListener('click', toggleTorch);
  els.btnAuto.addEventListener('click', ()=>{ autoMode=!autoMode; els.btnAuto.classList.toggle('primary',autoMode); els.status.textContent=autoMode?'Auto-capture: On':'Auto-capture: Off'; });
  els.btnOcr.addEventListener('click', runOcr);
  els.fOriginal && els.fOriginal.addEventListener('click', ()=>setFilter('original'));
  els.fGray && els.fGray.addEventListener('click', ()=>setFilter('gray'));
  els.fBinarize && els.fBinarize.addEventListener('click', ()=>setFilter('binary'));
  els.btnAdjust.addEventListener('click', ()=>{ if(!croppedCanvas) return; editMode=true; els.btnApply.hidden=false; els.btnAdjust.disabled=true; editQuad=toPreviewQuadFromCrop(); drawEditOverlay(); });
  els.btnApply.addEventListener('click', ()=>{ if(!editMode||!editQuad) return; applyAdjustedWarp(); editMode=false; editQuad=null; els.btnApply.hidden=true; els.btnAdjust.disabled=false; });

  // keep overlay aligned after resize/orientation change
  window.addEventListener('resize', () => {
    const q = smoothQuad ? smoothQuad.map(p => ({ x: p.x * detScale.sx, y: p.y * detScale.sy })) : null;
    drawOverlay(q ? videoToOverlayPoints(q) : null);
  });

  // enable dragging in Adjust mode
  bindPreviewDrag();
}

function boot(){
  const cvReady = new Promise(res=>{ if(window.cv && cv.getBuildInformation) return res(); const t=setInterval(()=>{ if(window.cv && cv.getBuildInformation){ clearInterval(t); res(); } },50); });
  Promise.all([initCamera(), cvReady]).then(async ()=>{
    detectorRunning=true; requestAnimationFrame(loop);
    try{ tWorker = await Tesseract.createWorker('eng', 1); await tWorker.setParameters({ tessedit_pageseg_mode: 6, preserve_interword_spaces: '1' }); els.status.textContent='Camera & OCR ready'; }catch(e){}
  });
  setFilter('original');
  wire();
}
document.addEventListener('DOMContentLoaded', boot);
