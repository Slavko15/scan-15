// detector.js — robust, synchronous detector with polarity + guaranteed fallback
// Implements: 1️⃣ Lab→gray polarity detection 2️⃣ Guaranteed fallback 3️⃣ Softer gates

function polyArea(pts){ let a=0; for(let i=0;i<pts.length;i++){const j=(i+1)%pts.length;a+=pts[i].x*pts[j].y-pts[j].x*pts[i].y;}return Math.abs(a/2); }

function illumCorrectGray(src){
  const g=new cv.Mat();cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
  const bg=new cv.Mat();cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
  const corr=new cv.Mat();cv.subtract(g,bg,corr);cv.normalize(corr,corr,0,255,cv.NORM_MINMAX);
  g.delete();k.delete();bg.delete();return corr;
}

/* ---------- polarity-aware masks ---------- */
function maskPolarity(src){
  try{
    if('COLOR_RGBA2Lab' in cv && Number.isInteger(cv.COLOR_RGBA2Lab)){
      const lab=new cv.Mat();cv.cvtColor(src,lab,cv.COLOR_RGBA2Lab);
      const planes=new cv.MatVector();cv.split(lab,planes);const L=planes.get(0);
      const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
      const bg=new cv.Mat();cv.morphologyEx(L,bg,cv.MORPH_OPEN,k);
      const flat=new cv.Mat();cv.subtract(L,bg,flat);cv.normalize(flat,flat,0,255,cv.NORM_MINMAX);
      const bright=new cv.Mat();cv.threshold(flat,bright,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
      const inv=new cv.Mat();cv.bitwise_not(flat,inv);
      const dark=new cv.Mat();cv.threshold(inv,dark,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
      lab.delete();planes.delete();L.delete();k.delete();bg.delete();flat.delete();inv.delete();
      return {bright,dark};
    }
  }catch(e){ /* fall through */ }
  // fallback grayscale
  const g=new cv.Mat();cv.cvtColor(src,g,cv.COLOR_RGBA2GRAY);
  const k=cv.getStructuringElement(cv.MORPH_RECT,new cv.Size(31,31));
  const bg=new cv.Mat();cv.morphologyEx(g,bg,cv.MORPH_OPEN,k);
  const flat=new cv.Mat();cv.subtract(g,bg,flat);cv.normalize(flat,flat,0,255,cv.NORM_MINMAX);
  const bright=new cv.Mat();cv.threshold(flat,bright,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
  const inv=new cv.Mat();cv.bitwise_not(flat,inv);
  const dark=new cv.Mat();cv.threshold(inv,dark,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
  g.delete();k.delete();bg.delete();flat.delete();inv.delete();
  return {bright,dark};
}

/* ---------- contour → quad ---------- */
function quadFromMask(maskMat){
  const cs=new cv.MatVector(),h=new cv.Mat();
  cv.findContours(maskMat,cs,h,cv.RETR_EXTERNAL,cv.CHAIN_APPROX_SIMPLE);
  let best=null,bestArea=0;
  for(let i=0;i<cs.size();i++){const c=cs.get(i);const a=cv.contourArea(c);if(a>bestArea){bestArea=a;best=c;}}
  if(!best){cs.delete();h.delete();return null;}
  const peri=cv.arcLength(best,true);
  const approx=new cv.Mat();cv.approxPolyDP(best,approx,0.02*peri,true);
  let quad=null;
  if(approx.rows===4&&cv.isContourConvex(approx)){
    quad=[];for(let j=0;j<4;j++){const p=approx.intPtr(j,0);quad.push({x:p[0],y:p[1]});}
  }else{
    const r=cv.boundingRect(best);
    quad=[{x:r.x,y:r.y},{x:r.x+r.width,y:r.y},{x:r.x+r.width,y:r.y+r.height},{x:r.x,y:r.y+r.height}];
  }
  approx.delete();cs.delete();h.delete();return quad;
}

/* ---------- main entry ---------- */
export function findDocumentQuad(src){
  const cands=[];
  // 1️⃣ polarity route (most reliable)
  try{
    const masks=maskPolarity(src);
    const qb=quadFromMask(masks.bright);
    const qd=quadFromMask(masks.dark);
    if(qb)cands.push({area:polyArea(qb),pts:qb,src:'bright'});
    if(qd)cands.push({area:polyArea(qd),pts:qd,src:'dark'});
    masks.bright.delete();masks.dark.delete();
  }catch(e){console.warn('maskPolarity failed',e);}

  // 2️⃣ edge fallback (Canny)
  try{
    const g=illumCorrectGray(src);
    const e=new cv.Mat();cv.Canny(g,e,50,150);
    const q=quadFromMask(e);if(q)cands.push({area:polyArea(q),pts:q,src:'edge'});
    g.delete();e.delete();
  }catch(e){}

  if(cands.length){
    cands.sort((a,b)=>b.area-a.area);
    const q=cands[0].pts;
    const sum=p=>p.x+p.y,diff=p=>p.x-p.y;
    const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
    const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
    const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
    const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
    return [tl,tr,br,bl];
  }

  // 3️⃣ guaranteed fallback: simple Otsu blob
  try{
    const g=illumCorrectGray(src);
    const bin=new cv.Mat();cv.threshold(g,bin,0,255,cv.THRESH_BINARY+cv.THRESH_OTSU);
    const q=quadFromMask(bin);
    g.delete();bin.delete();
    if(q){
      const sum=p=>p.x+p.y,diff=p=>p.x-p.y;
      const tl=q.reduce((a,b)=>sum(a)<sum(b)?a:b);
      const br=q.reduce((a,b)=>sum(a)>sum(b)?a:b);
      const tr=q.reduce((a,b)=>diff(a)>diff(b)?a:b);
      const bl=q.reduce((a,b)=>diff(a)<diff(b)?a:b);
      return [tl,tr,br,bl];
    }
  }catch(e){}

  // 4️⃣ absolute fallback: centered 70 %
  const W=src.cols,H=src.rows,s=0.7;
  const w=W*s,h=H*s,x=(W-w)/2,y=(H-h)/2;
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
}

/* ---------- soft gating ---------- */
export function isDocCandidate(quad,imgW,imgH){
  const area=polyArea(quad),ratio=area/(imgW*imgH);
  const wTop=Math.hypot(quad[1].x-quad[0].x,quad[1].y-quad[0].y);
  const wBot=Math.hypot(quad[2].x-quad[3].x,quad[2].y-quad[3].y);
  const hLeft=Math.hypot(quad[3].x-quad[0].x,quad[3].y-quad[0].y);
  const hRight=Math.hypot(quad[2].x-quad[1].x,quad[2].y-quad[1].y);
  const ar=Math.max(wTop,wBot)/Math.max(1,Math.max(hLeft,hRight));
  if(ratio<0.08)return{ok:false,reason:'Move closer'};
  if(ar<0.22||ar>3.3)return{ok:false,reason:'Adjust angle'};
  return{ok:true,reason:'Hold steady…'};
}
