"use strict";
module.exports=async function contour(dense=false){
  const code=await(await fetch("photoshop.js")).text(),PS=TypeRPhotoshop;
  const first=code.indexOf("  const canFilter ="),end=code.indexOf("  const softened =",first);
  if(first<0||end<0)throw Error("Feather function missing");
  const blur=Function("newCanvas",code.slice(first,end)+"\nreturn blurAlpha")(PS.newCanvas);
  const c=PS.newCanvas(1800,2400),ctx=c.getContext("2d",{willReadFrequently:true});
  if(dense){
    let seed=1351;
    const input=ctx.createImageData(c.width,c.height);
    for(let i=3;i<input.data.length;i+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      input.data[i]=seed>>>24;
    }
    ctx.putImageData(input,0,0);
  }else for(let i=0;i<18;i++){
    ctx.fillRect(i*757%1500,i*983%2111,i*59%190+75,i*81%240+125);
  }
  const metrics=[];
  for(const size of dense?[.55,.75,1,1.5,4,4.1,7,9,36,55]:[1.5,4,36]){
    const start=performance.now(),next=blur(c,size);
    const data=next.getContext("2d").getImageData(0,0,c.width,c.height).data;
    const ms=performance.now()-start;
    let sum=0,selected=0;
    for(let i=3;i<data.length;i+=4){sum+=data[i];if(data[i]>=128)selected++;}
    const row={size,ms,sum,selected};
    if(dense){
      const fingerprint=await crypto.subtle.digest("SHA-256",data);
      row.hash=Array.from(new Uint8Array(fingerprint),x=>x.toString(16).padStart(2,"0")).join("");
    }
    metrics.push(row);
    next.width=next.height=1;
  }
  return metrics;
};
