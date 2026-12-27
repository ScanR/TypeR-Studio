"use strict";
// Include the first frame of an actual PSD import. The other layers
// workload starts from canvases that have already been created and edited.
module.exports=async function importedLayers(){
  const PS=TypeRPhotoshop,lib=await TypeRPSD.library(),w=1280,h=1704;
  const fixture=()=>{
    let seed=444;
    const children=["normal","normal","multiply","soft light","color dodge","saturation"].map((blendMode,j)=>{
      const imageData=new ImageData(w,h);
      const values=new Uint32Array(imageData.data.buffer);
      for(let i=0;i<values.length;i++){
        seed=Math.imul(seed,1664525)+1013904223>>>0;
        values[i]=j===0?(seed|0xff000000):seed;
      }
      return {imageData,name:"Layer "+j,blendMode,opacity:[1,.35,1,.77,.5,.85][j]};
    });
    return lib.writePsd({width:w,height:h,children},{generateThumbnail:false});
  };
  const start=performance.now();
  const packed=fixture();
  const prepared=performance.now()-start;
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const results={};
  for(const name of ["first","second"]){
    await frame();
    const plane=PS.newCanvas(w,h),ctx=plane.getContext("2d",{willReadFrequently:true});
    const begun=performance.now();
    const page=await TypeRPSD.read(packed,"Paint.psd");
    const decoded=performance.now();
    if(page.layers.length!==6||page.layers[5].blend!=="saturation")throw Error("Layer data missing");
    const doc=PS.ops.addDoc({...page,path:"new://"+name,name:"Paint.psd"});
    PS.paintDoc(doc,ctx);
    const pixels=ctx.getImageData(0,0,w,h).data;
    const painted=performance.now();
    await frame();await frame();
    const ready=performance.now();
    const marks=performance.now();
    for(let i=0;i<20;i++){
      const left=i*133%(w-224),top=i*53%(h-160);
      PS.paintDoc(doc,ctx,{screen:true,rect:{left,top,right:left+224,bottom:top+160}});
    }
    const after=ctx.getImageData(0,0,w,h).data;
    const dirtyMs=performance.now()-marks;
    let max=0,ink=0,alpha=0;
    for(let i=0;i<pixels.length;i+=4){
      ink+=pixels[i]+pixels[i+1]+pixels[i+2];
      alpha+=pixels[i+3];
      for(let j=0;j<4;j++)max=Math.max(max,Math.abs(pixels[i+j]-after[i+j]));
    }
    if(alpha!==w*h*255||max>1)throw Error("Page changed after a partial repaint "+max);
    const digest=[...new Uint8Array(await crypto.subtle.digest("SHA-256",pixels))].map(x=>x.toString(16).padStart(2,"0")).join("");
    results[name]={ms:painted-begun,decodeMs:decoded-begun,paintMs:painted-decoded,framesMs:ready-begun,dirtyMs,max,ink,digest};
    plane.width=0;
    PS.ops.closeDoc(doc);
  }
  return {bytes:packed.byteLength,prepareMs:prepared,...results};
};
