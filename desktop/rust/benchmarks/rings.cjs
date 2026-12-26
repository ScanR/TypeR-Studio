"use strict";
module.exports=async function paths(make){
  const w=1480,h=1960,page=make({w,h}),dots=make({w,h,kind:"dots"});
  const mask=TypeRPhotoshop.ops.maskSelection;
  const start=performance.now();
  const a=mask(page,w,h,7,9).rings;
  const split=performance.now();
  const b=mask(dots,w,h,7,9).rings;
  const end=performance.now();
  const bytes=new TextEncoder().encode(JSON.stringify([a,b]));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms:end-start,pageMs:split-start,dotsMs:end-split,hash,count:a.length+b.length};
};
