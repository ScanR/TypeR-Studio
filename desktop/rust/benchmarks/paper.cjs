"use strict";
module.exports=async function captions(make){
  const {w,h,full,rgba}=make({w:1800,h:2400,grid:true});
  await new Promise(requestAnimationFrame);
  const start=performance.now();
  const areas=TypeRTextMask.areasOf(full,rgba,w,h,4,5);
  const ms=performance.now()-start;
  const parts=[];
  let flat=0,shaded=0;
  for(const area of areas){
    parts.push(new Int32Array([area.left,area.top,area.width,area.height,area.count,area.plain,
        area.colour?.r??-1,area.colour?.g??-1,area.colour?.b??-1]),area.data,area.whole);
    if(area.pixels){parts.push(area.pixels);shaded++;}else if(area.plain)flat++;
  }
  const bytes=await new Blob(parts).arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms,flat,shaded,wanted:areas.length-flat-shaded,hash};
};
