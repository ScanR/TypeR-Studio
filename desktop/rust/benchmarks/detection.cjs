"use strict";
module.exports=async function postProcess(make){
  const w=1600,h=2100,tm=TypeRTextMask;
  const {page,detected}=make(w,h,"print");
  const t0=performance.now();
  const core=tm.ellipses(detected,page.data,w,h);
  const t1=performance.now();
  const mask=tm.dilate(core,w,h,5);
  const t2=performance.now();
  const areas=tm.textAreas(mask,page.data,w,h,3,core);
  const t3=performance.now();
  const parts=[mask,core];
  for(const a of areas){
    parts.push(new Int32Array([a.left,a.top,a.width,a.height,a.count]));
    parts.push(a.data);
  }
  const blob=new Blob(parts);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms:t3-t0,dotsMs:t1-t0,growMs:t2-t1,areasMs:t3-t2,hash,count:areas.length};
};
