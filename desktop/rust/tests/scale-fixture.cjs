"use strict";
async function resizeSample({w,h,x,y,alpha=false,pattern="noise",dx=0,dy=0,offset=false}){
  const PS=TypeRPhotoshop;
  const canvas=PS.newCanvas(w,h),c=canvas.getContext("2d");
  const p=c.createImageData(w,h);
  let seed=97657;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24)&255;
  for(let i=0;i<w*h;i++){
    const a=i%w,b=i/w|0;
    const v=pattern==="dots"?((a*3+b*5)%9<2?255:0):random();
    p.data.set([v,pattern==="color"?random():v,pattern==="color"?random():v,alpha?random():255],i*4);
  }
  c.putImageData(p,0,0);
  const bytes=async target=>{
    const cc=target.getContext("2d");
    const a=cc.getImageData(0,0,target.width,target.height).data;
    const blob=new Blob([a]);
    return new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(",")[1]);f.readAsDataURL(blob);});
  };
  const original=TypeRDesktop.scalePicture;let applied=false;
  if(original)TypeRDesktop.scalePicture=(...args)=>{applied=original(...args);return applied;};
  const doc=PS.ops.addDoc({name:"measure.png",path:"new://scale"+w+"-"+x,width:w,height:h,resolution:72,
     layers:[{id:9412,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:!offset,bitmap:canvas,dx,dy}]});
  try{
    PS.ops.resizeImage(x,y,72);
    const layer=doc.state.layers[0],visual=PS.visualOf(layer,doc);
    const real=visual.canvas;
    return {image:await bytes(real),applied,width:real.width,height:real.height,left:visual.x,top:visual.y};
  }finally{if(original)TypeRDesktop.scalePicture=original;PS.ops.closeDoc(doc);}
}
const pages=[
 [1,1,7,9],[7,9,13,9],[7,9,7,21],[7,9,7,8],[7,9,8,10],[7,9,14,18],[7,9,14,19],[7,9,5,21],[7,9,18,8],[7,9,11,7],
 [13,17,5,7],[59,44,31,37],[59,47,83,59],[82,93,42,37],[128,127,99,110],[142,139,174,251],[88,90,120,110],
 [301,302,299,261],[401,316,291,233],[471,499,143,225],[641,531,320,265],[540,420,81,73],
];
const shifted=[
 [7,9,13,9,1,1],[7,9,9,21,2,-2],[7,9,8,7,-1,1],[7,9,8,10,3,-4],
 [17,21,12,16,2,1],[13,17,5,7,1,-1],[59,44,31,37,5,7],[59,47,83,59,9,-2],
 [82,93,42,37,31,5],[128,127,99,110,-12,-6],[142,139,174,251,8,34],[88,90,120,110,5,3],
 [12,16,6,8,1,1],[12,16,18,24,1,1],[16,8,24,12,3,3],[16,16,4,4,2,2],[8,8,4,4,-3,3],
 [26,18,13,9,7,5],[64,48,32,24,1,1],[80,40,120,60,1,1],[8,12,4,9,1,1],[16,8,8,11,3,3],
];
const samples=[...pages,...shifted].flatMap(([w,h,x,y,dx=0,dy=0])=>
  [false,true].map(alpha=>({w,h,x,y,dx,dy,alpha,offset:!!(dx||dy),pattern:"color"})));
for(const [w,h,x,y] of [[50,41,25,21],[48,42,24,21],[50,41,13,11],[53,32,85,61]])samples.push({w,h,x,y,pattern:"dots"});
if(process.env.TYPER_LARGE_TESTS){
  const large=[
    [2400,3500,1200,1750],[1800,2400,1380,1840],[1200,1600,1800,2400],
    [987,1243,709,784],[2125,3201,1500,2700],[3494,128,1716,84],
  ];
  for(const [w,h,x,y]of large)samples.push({w,h,x,y,pattern:"dots",large:true});
}
// A resize produces a new image layer. Reproduce the two different
// rounding rules for Normal and Multiply on a software export target.
async function afterResize() {
 const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
 await D.rasterReady;
 const out=[];
 for (const [w,h,full] of [[814,640,false],[1700,800,false],[2348,1824,false],[2348,1824,true]]){
   const bitmap=PS.newCanvas(w,h),ctx=bitmap.getContext("2d");
   const p=ctx.createImageData(w,h),px=new Uint32Array(p.data.buffer);
   for(let i=0;i<px.length;i++)px[i]=Math.imul(i+873,534563871)|(full?0xff000000:0);
   ctx.putImageData(p,0,0);
   const v=PS.newRaster("Scan",{bitmap,opacity:.55});
   const doc=ops.addDoc({name:"a",path:"new://a",width:w,height:h,resolution:72,layers:[v]});
   try{
    ops.resizeImage(w/2,h/2,300);
    const src=doc.state.layers[0].bitmap;
    const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
    const row={w,h,full};
    for(const mode of ["source-over","multiply"]){
      const canvas=PS.newCanvas(w/2,h/2),c=canvas.getContext("2d",{willReadFrequently:true});
      c.fillStyle="#a5af67";c.fillRect(0,0,w/2,h/2);
      if(!D.composeLayer?.(c,src,0,0,mode,.55)){
        c.globalAlpha=.55;c.globalCompositeOperation=mode;c.drawImage(src,0,0);
      }
      const pixels=c.getImageData(0,0,w/2,h/2).data;
      row[mode]=[await hash(pixels),pixels.length];
      canvas.width=0;
    }
    out.push(row);
   }finally{ops.closeDoc(doc);}
 }
 return out;
}
module.exports={resizeSample,samples,afterResize};
