"use strict";
module.exports=async function styles(spec){
  const PS=TypeRPhotoshop,ops=PS.ops,w=1040,h=712;
  const doc=ops.newDocument({name:"Layer effects",width:w,height:h,resolution:72,background:"#fff"});
  const canvas=document.createElement("canvas");canvas.width=w;canvas.height=h;
  const mask=canvas.getContext("2d",{willReadFrequently:true});
  mask.fillStyle="#323232";
  for(let i=0;i<48;i++){
    const x=89+(i%8)*108,y=62+Math.floor(i/8)*103;
    mask.fillRect(x,y,26,84);mask.fillRect(x+48,y+4,18,80);
    mask.fillRect(x+6,y+(i%3)*26,51,13);
    mask.fillStyle=i%2?"#232323":"#703837";
  }
  const layer=ops.newLayer("SFX",undefined,{bitmap:canvas});
  const target=document.createElement("canvas");target.width=w;target.height=h;
  const ctx=target.getContext("2d",{willReadFrequently:true});
  const timings={};
  for(const name of ["dropShadow","outerGlow","bevel","all"]){
    const stack=spec(name,name==="all"?2:5);
    await new Promise(requestAnimationFrame);
    const start=performance.now();
    ops.setLayerEffects([layer.id],stack);
    PS.paintDoc(doc,ctx);
    const data=ctx.getImageData(0,0,w,h).data;
    const ms=performance.now()-start;
    const hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",data))].map(x=>x.toString(16).padStart(2,"0")).join("");
    const sum=[0,0,0,0];
    for(let i=0;i<data.length;i++)sum[i%4]+=data[i];
    timings[name]={ms,hash,sum};
  }
  return timings;
};
