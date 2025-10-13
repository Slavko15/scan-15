// detector.js (ES module)
// Robust receipt/document detection + image filters + optional ESRGAN SR

import { polyArea } from './utils.js';

// ---------- Low-level helpers ----------
function autoCanny(gray){
  const hist = new cv.Mat(), mask = new cv.Mat();
  cv.calcHist(gray,[0],mask,hist,[256],[0,256]);
  let total = gray.rows*gray.cols, s=0, med=0;
  for(let i=0;i<256;i++){ s+=hist.data32F[i]; if(s>=total/2){ med=i; break; } }
  hist.delete(); mask.delete();
  const sigma=.33;
  return { lower: Math.max(0,(1-sigma)*med), upper: Math.min(255,(1+sigma)*med) };
}
function illumCorrectGray(src){
  const g=new cv.Mat(); cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
  const bg=new cv.Mat(); cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
  const corr=new cv.Mat(); cv.subtract(g,bg,corr); cv.normalize(corr,corr,0,255,cv.NORM_MINMAX);
  g.delete(); k.delete(); bg.delete();
  return corr;
}

// ---------- Edge / mask routes ----------
function edgesA(src){ // illum → CLAHE → bilateral → autoCanny
  const corr = illumCorrectGray(src);
  const clahe = new cv.CLAHE(2.0, new cv.Size(8,8));
  const eq = new cv.Mat(); clahe.apply(corr, eq);
  const blur = new cv.Mat(); cv.bilateralFilter(eq, blur, 7, 75, 75);
  const th = autoCanny(blur);
  const e = new cv.Mat(); cv.Canny(blur, e, th.lower, th.upper);
  clahe.delete(); eq.delete(); blur.delete(); corr.delete();
  return e;
}
function maskB(src){ // illum → invert/adaptive → (maybe Otsu) → close/open
  const corr = illumCorrectGray(src);
  const inv = new cv.Mat(); cv.bitwise_not(corr, inv);
  let bin = new cv.Mat();
  cv.adaptiveThreshold(inv, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 5);
  if (cv.countNonZero(bin) < bin.rows*bin.cols*0.02){
    const bin2=new cv.Mat();
    cv.threshold(corr, bin2, 0, 255, cv.THRESH_BINARY+cv.THRESH_OTSU);
    bin.delete(); bin=bin2;
  }
  const kClose=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(13,13));
  cv.morphologyEx(bin, bin, cv.MORPH_CLOSE, kClose);
  const kOpen =cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(7,7));
  cv.morphologyEx(bin, bin, cv.MORPH_OPEN,  kOpen);
  corr.delete(); inv.delete(); kClose.delete(); kOpen.delete();
  return bin;
}
function edgesC(src){ // Scharr gradients → Otsu → open
  const corr = illumCorrectGray(src);
  const gx=new cv.Mat(), gy=new cv.Mat();
  cv.Scharr(corr, gx, cv.CV_16S, 1, 0);
  cv.Scharr(corr, gy, cv.CV_16S, 0, 1);
  const ax=new cv.Mat(), ay=new cv.Mat();
  cv.convertScaleAbs(gx, ax); cv.convertScaleAbs(gy, ay);
  const mag=new cv.Mat(); cv.addWeighted(ax, .5, ay, .5, 0, mag);
  const edges=new cv.Mat(); cv.threshold(mag, edges, 0, 255, cv.THRESH_BINARY+cv.THRESH_OTSU);
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3,3));
  cv.morphologyEx(edges, edges, cv.MORPH_OPEN, k);
  corr.delete(); gx.delete(); gy.delete(); ax.delete(); ay.delete(); mag.delete(); k.delete();
  return edges;
}


// Bright-on-dark AND dark-on-bright paper mask (Lab + robust thresholds)
function maskPolarity(srcRGBA){
  // 1) Lab → use L channel (perceived lightness)
  const lab = new cv.Mat(); cv.cvtColor(srcRGBA, lab, cv.COLOR_RGBA2Lab);
  const chan = new cv.MatVector(); cv.split(lab, chan);
  const L = chan.get(0); // 0..255

  // 2) Illumination flatten (morph open) + normalize
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(31,31));
  const bg = new cv.Mat(); cv.morphologyEx(L, bg, cv.MORPH_OPEN, k);
  const flat = new cv.Mat(); cv.subtract(L, bg, flat); cv.normalize(flat, flat, 0, 255, cv.NORM_MINMAX);

  // 3) Two polarities
  const bright = new cv.Mat(); // receipt brighter than background
  cv.threshold(flat, bright, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);

  const inv = new cv.Mat(); cv.bitwise_not(flat, inv);
  const dark = new cv.Mat();  // receipt darker than background
  cv.threshold(inv, dark, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);

  // 4) Post-process both → close→open to join paper area
  const closeK = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15,15));
  const openK  = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7,7));
  [bright, dark].forEach(m => {
    cv.morphologyEx(m, m, cv.MORPH_CLOSE, closeK);
    cv.morphologyEx(m, m, cv.MORPH_OPEN,  openK);
  });

  // cleanup
  lab.delete(); L.delete(); bg.delete(); flat.delete(); inv.delete();
  chan.delete(); k.delete(); closeK.delete(); openK.delete();

  return { brightMask: bright, darkMask: dark };
}



function quadFromMask(maskMat){
  // find largest contour
  const cs = new cv.MatVector(), h = new cv.Mat();
  cv.findContours(maskMat, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best=null, bestArea=0;
  for(let i=0;i<cs.size();i++){
    const cnt = cs.get(i);
    const a = cv.contourArea(cnt);
    if(a>bestArea){ bestArea=a; best=cnt; }
  }
  if(!best){ cs.delete(); h.delete(); return null; }

  // try approx to 4; if not, convex hull; if not, bounding rect
  const peri = cv.arcLength(best, true);
  const approx = new cv.Mat(); cv.approxPolyDP(best, approx, 0.02*peri, true);

  let quad=null;
  if(approx.rows===4 && cv.isContourConvex(approx)){
    const pts=[]; for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
    quad = pts;
  }else{
    const hull=new cv.Mat(); cv.convexHull(best,hull,false,true);
    const peri2=cv.arcLength(hull,true);
    const approx2=new cv.Mat(); cv.approxPolyDP(hull,approx2,0.02*peri2,true);
    if(approx2.rows===4 && cv.isContourConvex(approx2)){
      const pts=[]; for(let j=0;j<4;j++){ const p=approx2.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
      quad=pts;
    }else{
      const r=cv.boundingRect(best);
      quad=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}];
    }
    hull.delete(); approx2.delete();
  }
  approx.delete(); cs.delete(); h.delete();
  return quad;
}

// ---------- Lines → rectangle (Scanbot-style) ----------
function lineAngle(l){ const dx=l.x2-l.x1, dy=l.y2-l.y1; return Math.atan2(dy, dx); }
function normLine(l){ const a=l.y1-l.y2, b=l.x2-l.x1, c=l.x1*l.y2 - l.x2*l.y1; const s=Math.hypot(a,b)||1; return {a:a/s,b:b/s,c:c/s}; }
function intersect(L1,L2){ const d=L1.a*L2.b - L2.a*L1.b; if(Math.abs(d)<1e-6) return null;
  const x=(L2.c*L1.b - L1.c*L2.b)/d*-1, y=(L1.c*L2.a - L2.c*L1.a)/d*-1; return {x,y}; }
function quadFromHoughClustered(edgesMat, imgW, imgH){
  const lines=new cv.Mat();
  cv.HoughLinesP(edgesMat, lines, 1, Math.PI/180, 60, 90, 12);
  if(lines.rows<4){ lines.delete(); return null; }
  const horiz=[], vert=[];
  for(let i=0;i<lines.rows;i++){
    const a=lines.intPtr(i,0); const l={x1:a[0],y1:a[1],x2:a[2],y2:a[3]};
    const ang=Math.abs(Math.sin(lineAngle(l)));
    (ang<0.5?horiz:vert).push(l);
  }
  if(horiz.length<2||vert.length<2){ lines.delete(); return null; }
  function pickExtremes(arr, axis){
    const lo = arr.reduce((m,l)=>Math.min(m, Math.min(l[axis+'1'],l[axis+'2'])), Infinity);
    const hi = arr.reduce((m,l)=>Math.max(m, Math.max(l[axis+'1'],l[axis+'2'])), -Infinity);
    const a = arr.reduce((best,l)=> (Math.abs(Math.min(l[axis+'1'],l[axis+'2'])-lo) <
                                     Math.abs(Math.min(best[axis+'1'],best[axis+'2'])-lo) ? l : best), arr[0]);
    const b = arr.reduce((best,l)=> (Math.abs(Math.max(l[axis+'1'],l[axis+'2'])-hi) <
                                     Math.abs(Math.max(best[axis+'1'],best[axis+'2'])-hi) ? l : best), arr[0]);
    return [a,b];
  }
  const [hTop,hBot] = pickExtremes(horiz,'y');
  const [vLeft,vRight] = pickExtremes(vert,'x');
  const Lh1=normLine(hTop), Lh2=normLine(hBot), Lv1=normLine(vLeft), Lv2=normLine(vRight);
  let tl=intersect(Lh1,Lv1), tr=intersect(Lh1,Lv2), br=intersect(Lh2,Lv2), bl=intersect(Lh2,Lv1);
  lines.delete();
  const pts=[tl,tr,br,bl]; if(pts.some(p=>!p)) return null;
  pts.forEach(p=>{ p.x=Math.min(Math.max(p.x,0),imgW-1); p.y=Math.min(Math.max(p.y,0),imgH-1); });
  return pts;
}

// ---------- Contours → convex hull quad ----------
function hullQuad(cnt){
  const hull=new cv.Mat(); cv.convexHull(cnt, hull, false, true);
  const peri=cv.arcLength(hull,true);
  const approx=new cv.Mat(); cv.approxPolyDP(hull, approx, 0.02*peri, true);
  let quad=null;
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

// ---------- Scoring ----------
function docBrightnessScore(srcRGBA, quad){
  const mask = new cv.Mat.zeros(srcRGBA.rows, srcRGBA.cols, cv.CV_8U);
  const poly = cv.matFromArray(4,1,cv.CV_32SC2, quad.flatMap(p=>[p.x,p.y]));
  cv.fillPoly(mask, [poly], new cv.Scalar(255));
  const gray=new cv.Mat(); cv.cvtColor(srcRGBA,gray,cv.COLOR_RGBA2GRAY);
  const meanIn=cv.mean(gray,mask)[0];
  const border=new cv.Mat(); const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(25,25));
  cv.dilate(mask,border,k); cv.bitwise_not(border,border);
  const meanOut=cv.mean(gray,border)[0];
  mask.delete(); poly.delete(); gray.delete(); border.delete(); k.delete();
  return Math.abs(meanIn-meanOut);
}
function rectangularityScore(q, imgW, imgH, edgeMap){ // area + right angles + edge energy
  const area=polyArea(q), cover=area/(imgW*imgH);
  const dev=[];
  for(let i=0;i<4;i++){
    const p0=q[(i+3)%4], p1=q[i], p2=q[(i+1)%4];
    const a=Math.atan2(p0.y-p1.y,p0.x-p1.x), b=Math.atan2(p2.y-p1.y,p2.x-p1.x);
    let ang=Math.abs((a-b)*180/Math.PI); ang=ang>180?360-ang:ang; dev.push(Math.abs(90-ang));
  }
  const right = 1 - Math.min(1, (dev.reduce((s,x)=>s+x,0)/4)/20);
  let edge = 0;
  if(edgeMap){
    const EM=edgeMap, N=20;
    for(let i=0;i<4;i++){
      const a=q[i], b=q[(i+1)%4]; let sum=0;
      for(let t=0;t<=N;t++){
        const x=Math.round(a.x+(b.x-a.x)*t/N), y=Math.round(a.y+(b.y-a.y)*t/N);
        if(x>=0&&x<EM.cols&&y>=0&&y<EM.rows) sum+=EM.ucharPtr(y,x)[0];
      }
      edge += sum/(N+1)/255;
    }
    edge = Math.min(1, edge/4);
  }
  return 0.55*cover + 0.35*right + 0.10*edge;
}

// ---------- Public: findDocumentQuad ----------
export function findDocumentQuad(src){
  const imgW=src.cols, imgH=src.rows;
  let cands=[];

  // Route A: edges
  {
    const eA=edgesA(src);
    const csA=new cv.MatVector(), hA=new cv.Mat();
    cv.findContours(eA, csA, hA, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for(let i=0;i<csA.size();i++){
      const cnt=csA.get(i);
      const peri=cv.arcLength(cnt,true);
      const approx=new cv.Mat(); cv.approxPolyDP(cnt,approx,0.015*peri,true);
      if(approx.rows===4 && cv.isContourConvex(approx)){
        const area=cv.contourArea(approx);
        const pts=[]; for(let j=0;j<4;j++){ const p=approx.intPtr(j,0); pts.push({x:p[0],y:p[1]}); }
        cands.push({area, pts, src:'A'});
      }else{
        const q=hullQuad(cnt); if(q){ cands.push({ area: cv.contourArea(cnt), pts:q, src:'A-hull'}); }
      }
      approx.delete(); cnt.delete();
    }
    hA.delete(); eA.delete(); csA.delete();
  }

  // Route B: mask (adaptive/otsu + morphology)
  {
    const mB=maskB(src);
    const csB=new cv.MatVector(), hB=new cv.Mat();
    cv.findContours(mB, csB, hB, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for(let i=0;i<csB.size();i++){
      const cnt=csB.get(i); const q=hullQuad(cnt);
      if(q){ cands.push({ area: cv.contourArea(cnt), pts:q, src:'B' }); }
      cnt.delete();
    }
    hB.delete(); mB.delete(); csB.delete();
  }

  // Route C: line-cluster rectangle
  {
    const eC=edgesC(src);
    const qC=quadFromHoughClustered(eC, imgW, imgH);
    if(qC) cands.push({ area: polyArea(qC), pts:qC, src:'C-lines' });
    eC.delete();
  }

  if(cands.length){
    // score by rectangularity using a clean edge map
    const eScore = edgesA(src);
    cands.forEach(c => c.score = rectangularityScore(c.pts, imgW, imgH, eScore));
    eScore.delete();
    cands.sort((a,b)=>b.score-a.score);
    const q=cands[0].pts;
    // Order TL,TR,BR,BL
    const sum=p=>p.x+p.y, diff=p=>p.x-p.y;
    const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
    const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
    const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
    return [tl,tr,br,bl];
  }


     // Route D: polarity-aware paper segmentation (works on both light & dark desks)
  {
    const { brightMask, darkMask } = maskPolarity(src);
    const qBright = quadFromMask(brightMask);
    const qDark   = quadFromMask(darkMask);
    if(qBright) cands.push({ area: polyArea(qBright), pts: qBright, src:'D-bright' });
    if(qDark)   cands.push({ area: polyArea(qDark),   pts: qDark,   src:'D-dark' });
    brightMask.delete(); darkMask.delete();
  }

  // Last-chance: bounding rect of largest blob
  const mLast=maskB(src);
  const cs=new cv.MatVector(), h=new cv.Mat();
  cv.findContours(mLast, cs, h, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best=null, bestArea=0;
  for(let i=0;i<cs.size();i++){ const cnt=cs.get(i); const a=cv.contourArea(cnt); if(a>bestArea){ bestArea=a; best=cnt; } }
  let rectQuad=null;
  if(best){
    const r=cv.boundingRect(best);
    rectQuad=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}];
  }
  h.delete(); cs.delete(); mLast.delete();
  return rectQuad; // may be null
}

// ---------- Candidate gate ----------
export function isDocCandidate(quad,imgW,imgH){
  const area=polyArea(quad); const areaRatio=area/(imgW*imgH);
  const wTop=Math.hypot(quad[1].x-quad[0].x,quad[1].y-quad[0].y);
  const wBot=Math.hypot(quad[2].x-quad[3].x,quad[2].y-quad[3].y);
  const hLeft=Math.hypot(quad[3].x-quad[0].x,quad[3].y-quad[0].y);
  const hRight=Math.hypot(quad[2].x-quad[1].x,quad[2].y-quad[1].y);
  const w=Math.max(wTop,wBot), h=Math.max(hLeft,hRight);
  const ar=w/Math.max(1,h), hFrac=h/imgH;

// replace the first two lines in the gate:
if(hFrac < 0.34 && areaRatio < 0.12) return {ok:false,reason:'Move closer'};
if(hFrac >= 0.34 && areaRatio < 0.08) return {ok:false,reason:'Move closer'};
// widen aspect range a bit
if(ar < 0.22 || ar > 3.3) return {ok:false,reason:'Adjust angle'};

  const inner={x0:imgW*0.08,y0:imgH*0.08,x1:imgW*0.92,y1:imgH*0.92};
  const centered=quad.some(p=>p.x>=inner.x0&&p.x<=inner.x1&&p.y>=inner.y0&&p.y<=inner.y1);
  if(!centered) return {ok:false,reason:'Center document'};
  return {ok:true,reason:'Hold steady…'};
}

// ---------- Filters ----------
export function enhanceAuto(canvas){
  const src=cv.imread(canvas);
  const gray=new cv.Mat(); cv.cvtColor(src,gray,cv.COLOR_RGBA2GRAY);
  const clahe=new cv.CLAHE(2.0,new cv.Size(8,8));
  const eq=new cv.Mat(); clahe.apply(gray,eq);
  const adj=new cv.Mat(); cv.convertScaleAbs(eq,adj,1.10,3);
  const blur=new cv.Mat(); cv.GaussianBlur(adj,blur,new cv.Size(0,0),1.5);
  const sharp=new cv.Mat(); cv.addWeighted(adj,1.4,blur,-0.4,0,sharp);
  const rgba=new cv.Mat(); cv.cvtColor(sharp,rgba,cv.COLOR_GRAY2RGBA);
  const out=document.createElement('canvas'); out.width=canvas.width; out.height=canvas.height;
  cv.imshow(out,rgba);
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

// ---------- ESRGAN (optional) ----------
const ESRGAN_MODEL_URL = window.ESRGAN_MODEL_URL || "";
let esrganModel=null, esrganScale=2;
async function loadEsrgan(){ if(!ESRGAN_MODEL_URL) return null; if(!window.tf) throw new Error('TFJS not loaded');
  if(esrganModel) return esrganModel;
  try{ esrganModel=await tf.loadGraphModel(ESRGAN_MODEL_URL); esrganScale=2; return esrganModel; }catch(e){ console.warn('ESRGAN load failed',e); return null; } }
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
  const src=cv.imread(canvas), blur=new cv.Mat(); cv.GaussianBlur(src,blur,new cv.Size(0,0),sigma);
  const sharp=new cv.Mat(); cv.addWeighted(src,1+amount,blur,-amount,0,sharp);
  const out=document.createElement('canvas'); out.width=canvas.width; out.height=canvas.height; cv.imshow(out,sharp);
  src.delete(); blur.delete(); sharp.delete(); return out;
}
export async function superRes2x(canvas){
  try{ const model=await loadEsrgan();
    if(model){ const up=await esrganUpscaleCanvas(canvas,256,16); return unsharpCanvas(up,0.8,0.25); }
  }catch(e){ console.warn('ESRGAN failed',e); }
  try{ if(window.tf){
    const t=tf.browser.fromPixels(canvas);
    const r=tf.image.resizeBilinear(t,[canvas.height*2,canvas.width*2],true);
    const px=await tf.browser.toPixels(r);
    const dst=document.createElement('canvas'); dst.width=canvas.width*2; dst.height=canvas.height*2;
    dst.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px),dst.width,dst.height),0,0);
    t.dispose(); r.dispose(); return unsharpCanvas(dst,1.0,0.35);
  }}catch(e){}
  const dst=document.createElement('canvas'); dst.width=canvas.width*2; dst.height=canvas.height*2;
  const ctx=dst.getContext('2d'); ctx.imageSmoothingEnabled=true; ctx.imageSmoothingQuality='high'; ctx.drawImage(canvas,0,0,dst.width,dst.height);
  return unsharpCanvas(dst,1.0,0.35);
}
