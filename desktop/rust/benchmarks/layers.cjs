"use strict";
module.exports=async function pages(){
  const PS=TypeRPhotoshop,{ops}=PS,w=1280,h=1704;
  const doc=ops.newDocument({name:"Colours",width:w,height:h,resolution:72,background:"#ffffff"});
  let seed=444;
  const picture=(i,opaque=false)=>{
    const bitmap=PS.newCanvas(w,h);
    const ctx=bitmap.getContext("2d");
    const content=ctx.createImageData(w,h);
    const values=new Uint32Array(content.data.buffer);
    for(let i=0;i<values.length;i++){
      seed=Math.imul(seed,1664525)+1013904223>>>0;
      values[i]=opaque?(seed|0xff000000):seed;
    }
    ctx.putImageData(content,0,0);
    return {bitmap,kind:"raster",id:PS.newId(),name:"Overlay "+i,dx:0,dy:0,opacity:1,blend:"normal",visible:true};
  };
  const lower=picture(0,true);
  const items=Array.from({length:5},(_,i)=>picture(i+1));
  const result={};
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  for(const [name,stack]of Object.entries({
      normal:[["normal",.55]], multiply:[["multiply",1]], dodge:[["color dodge",1]], tint:[["color",.8]],
      stack:[["normal",.35],["multiply",1],["soft light",.77],["color dodge",.5],["saturation",.85]]
  })){
    const layers=[lower,...stack.map(([blend,opacity],i)=>({...items[i],blend,opacity}))];
    ops.setLayers(layers,"Proof",{activeIds:[items[0].id]});
    const cold=PS.newCanvas(w,h),first=cold.getContext("2d",{willReadFrequently:true});
    const begun=performance.now();
    PS.paintDoc(doc,first);
    const raw=first.getImageData(0,0,w,h).data;
    const firstMs=performance.now()-begun;
    cold.width=0;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const full=PS.newCanvas(w,h),ctx=full.getContext("2d",{willReadFrequently:true});
    const start=performance.now();
    PS.paintDoc(doc,ctx);
    const bytes=ctx.getImageData(0,0,w,h).data;
    const ms=performance.now()-start;
    let energy=0;
    for(let i=0;i<bytes.length;i+=4)energy+=bytes[i]+bytes[i+1]+bytes[i+2];
    let digest=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(x=>x.toString(16).padStart(2,"0")).join("");
    const at=performance.now();
    for(let j=0;j<20;j++){
      const left=j*133%(w-224),top=j*53%(h-160);
      PS.paintDoc(doc,ctx,{screen:true,rect:{left,top,right:left+224,bottom:top+160}});
    }
    const after=ctx.getImageData(0,0,w,h).data;
    const dirtyMs=performance.now()-at;
    let max=0;
    for(let i=0;i<bytes.length;i++)max=Math.max(max,Math.abs(bytes[i]-after[i]));
    if(max>1)throw Error(name+" repaint "+max);
    // Change the real opacity dial, coalescing into one history step.
    // Include a read of every result to force the GPU to finish each frame.
    const last=layers.at(-1),moving=performance.now();
    let previewInk=0;
    for(const opacity of [.17,.63,.94,.41,.81]){
      ops.setLayerProps(last.id,{opacity},"Opacity Change","blend-dial-"+name);
      PS.paintDoc(doc,ctx);
      const data=ctx.getImageData(0,0,w,h).data;
      for(let j=0;j<data.length;j+=256)previewInk+=data[j]+data[j+1]+data[j+2];
    }
    const previewMs=performance.now()-moving;
    ops.setLayerProps(last.id,{opacity:last.opacity},"Opacity Change","blend-dial-"+name);
    let firstDelta=0;
    for(let i=0;i<raw.length;i++)firstDelta=Math.max(firstDelta,Math.abs(raw[i]-bytes[i]));
    if(firstDelta>1)throw Error(name+" first paint "+firstDelta);
    result[name]={ms,firstMs,firstDelta,dirtyMs,previewMs,previewInk,energy,digest,max};
    full.width=0;
  }
  return result;
};
