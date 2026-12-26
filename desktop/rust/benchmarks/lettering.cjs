"use strict";
// The published layout engine with identical glyph metrics for each host.
module.exports=async function fitChapter(make){
  const src=await(await fetch("harmonize.js")).text();
  const core=Function("module",src+"\nreturn module.exports;")({exports:{}});
  const entries=Array.from({length:250},(_,i)=>make(3835+i,4+i%18));
  const result=[];
  const start=performance.now();
  for(let i=0;i<entries.length;i++){
    const {cx,cy,bubble,own,others,text}=entries[i];
    const room=core.roomAt(bubble,cx,cy,own,i%3?[]:others,3.);
    for(const k of [.45,.55,.65,.75,.9,1,1.2,1.4]){
      const {n,clear}=core.bestAt(text,room,k);
      const ends=n?core.breaksFor(text,room,k,n,clear*.8)?.ends:null;
      result.push([n,clear,ends]);
    }
  }
  const ms=performance.now()-start;
  const data=new TextEncoder().encode(JSON.stringify(result));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms,hash,count:result.length,found:result.filter(v=>v[0]>0).length};
};
