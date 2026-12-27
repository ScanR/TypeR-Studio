"use strict";
const make=require("../tests/stylus-fixture.cjs");
async function stylus(make){
  const count=240;
  const inputs=Array.from({length:count},(_,i)=>{
    const data=make(i%108,true);
    // Compare homogeneous tips on all revisions, including the Electron
    // release that still blended color into the next monochrome tip.
    if(data.brush.tips.length>1)data.brush.tips.fill(data.brush.tips[0]);
    return data;
  });
  const w=273,h=109,n=w*h*4,ink=new Float32Array(n),out=new Uint8ClampedArray(n*count);
  const started=performance.now();
  let pointsSeen=0;
  for(let i=0;i<inputs.length;i++){
    const {brush,options,points}=inputs[i];
    const stroke=TypeRBrushEngine.begin(brush,options);
    for(const args of points)stroke.add(...args);
    pointsSeen+=points.length;
    stroke.end();
    stroke.read(-16,-9,w,h,ink,false);
    stroke.dispose?.();
    for(let j=0;j<n;j+=4){
      const offset=i*n+j;
      out[offset]=ink[j];
      out[offset+1]=ink[j+1];
      out[offset+2]=ink[j+2];
      out[offset+3]=ink[j+3]*255;
    }
  }
  const ms=performance.now()-started;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",out)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms,strokes:count,points:pointsSeen,hash};
}
module.exports="("+stylus+")("+make+")";
