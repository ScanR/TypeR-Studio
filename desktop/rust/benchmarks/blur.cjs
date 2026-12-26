"use strict";
// Pass the same coefficients and buffers into the actual synchronous
// filter functions. Electron runs their original JS fallback.
const path=require("node:path"),fs=require("node:fs");
const source=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
const start=source.indexOf("  const BLUR_VARIANCES =");
const end=source.indexOf("  const blurClip =",start);
if(start<0||end<=start)throw Error("Blur source not found");
async function run(){
  const w=1200,h=1600,rect={left:0,top:0,right:w,bottom:h};
  let state=143;
  const data=Uint8ClampedArray.from({length:w*h*4},(_,i)=>i%4===3?(i%17?255:0):
     (state=Math.imul(state,1664525)+1013904223>>>0)>>>24);
  const out={};
  for(const [name,how] of [["gaussian2",blurVariance(2)],["gaussian18",blurVariance(18)],["motion",motionKernel(37,71)]]){
    const src=new ImageData(data.slice(),w,h);
    const start=performance.now();
    blurImage(src,how,rect,null,false,false);
    const ms=performance.now()-start;
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",src.data)),v=>v.toString(16).padStart(2,"0")).join("");
    out[name]={ms,hash};
  }
  return out;
}
module.exports="(async()=>{"+source.slice(start,end)+"\nreturn ("+run+")();})()";
