"use strict";
// Start with a completed output canvas as in UpscaleR. Include the
// transfer into the native encoder. Exclude the model and disk I/O.
module.exports=async function upscaledExport(){
  const output={};
  for(const [name,width,height]of [["page",2800,4096],["cover",1800,2400]]){
    const frame=new OffscreenCanvas(width,height),ctx=frame.getContext("2d",{willReadFrequently:true});
    const data=ctx.createImageData(width,height);
    const raw=new Uint32Array(data.data.buffer);
    for(let i=0;i<raw.length;i++){
      const x=i%width,y=(i/width)|0;
      const v=x*y%97<11?(i*77)&255:x%191+y%127<145?254:190;
      raw[i]=name==="page"?(v*65793)|0xff000000:((x&255)<<16)|((y&255)<<8)|v|0xff000000;
    }
    ctx.putImageData(data,0,0);
    const start=performance.now();
    const api=window.TypeRDesktop?.upscale;
    let blob;
    if(api?.encodeCanvas){
      const pixels=ctx.getImageData(0,0,width,height).data;
      blob=await api.encodeCanvas({width,height,pixels});
    }else{
      const png=await frame.convertToBlob({type:"image/png"});
      blob=await TypeRPhotoshop.optimizeImage(png);
    }
    const ms=performance.now()-start;
    let rgba;
    if(api?.encodeCanvas){
      const read=await TypeRDesktop.readPicture(new File([blob],"out.png",{type:blob.type}));
      rgba=read.image.data;
    }else{
      const image=await createImageBitmap(blob);
      ctx.clearRect(0,0,width,height);
      ctx.drawImage(image,0,0);
      image.close();
      rgba=ctx.getImageData(0,0,width,height).data;
    }
    if(!rgba.every((x,i)=>x===data.data[i]))throw Error("PNG samples changed");
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",rgba)),n=>n.toString(16).padStart(2,"0")).join("");
    output[name]={hash,bytes:blob.size,ms};
    frame.width=0;
  }
  return {...output,hash:output.page.hash+"-"+output.cover.hash};
};
