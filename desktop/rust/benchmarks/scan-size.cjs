"use strict";
// Start with a file (the same PNG bytes in each host), not a ready-made
// canvas. Separate the cost of opening from the first edit and readback.
module.exports=async function resizeScan(data){
  const PS=TypeRPhotoshop,ops=PS.ops;
  const file=new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],"screen.png",{type:"image/png"});
  const out={};
  const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
  const first=performance.now();
  const doc=await ops.openBlob(file,file.name,"new://art");
  out.openMs=performance.now()-first;
  try{
    if(doc.width!==2400||doc.height!==3500)throw Error("Bad scan");
    const picture=doc.state.layers[0].bitmap;
    out.readOften=!!picture.getContext("2d").getContextAttributes?.().willReadFrequently;
    const ready=performance.now();
    ops.resizeImage(1200,1750,300);
    const submitted=performance.now();
    const layer=doc.state.layers[0];
    const pixels=layer.bitmap.getContext("2d").getImageData(0,0,1200,1750).data;
    const read=performance.now();
    out.submitMs=submitted-ready;out.resizeMs=read-ready;out.ms=read-first;
    out.hash=await hash(pixels);
    out.ink=0;
    for(let i=0;i<pixels.length;i+=4)out.ink+=255-pixels[i];
    ops.undo();
    if(doc.width!==2400||doc.height!==3500)throw Error("Undo failed");
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const other=performance.now();
    ops.resizeImage(1200,1750,300);
    const bytes=doc.state.layers[0].bitmap.getContext("2d").getImageData(0,0,1200,1750).data;
    out.secondMs=performance.now()-other;
    if(out.hash!==await hash(bytes))throw Error("Resizing changed after undo");
    return out;
  }finally{ops.closeDoc(doc);}
};
