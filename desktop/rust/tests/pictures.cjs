"use strict";
// Build the input once using the application. No downloaded photos or
// private work files. A masked screen, colour pattern, panels and text
// strokes exercise grayscale, multichannel and transparent decoding.
const names=["cover.jpg","page.jpg","ink.png","paper.png","cutout.png","cover.webp","alpha.webp"];
async function makePictures({width:w,height:h,names}){
  const PS=TypeRPhotoshop;
  const canvas=PS.newCanvas(w,h);
  const c=canvas.getContext("2d",{willReadFrequently:true});
  const image=c.createImageData(w,h);
  const words=new Uint32Array(image.data.buffer);
  for(const name of names){
    const type=name.endsWith(".png")?"image/png":name.endsWith(".jpg")?"image/jpeg":"image/webp";
    const alpha=name.startsWith("alpha")||name.startsWith("cutout");
    const color=alpha||name.startsWith("cover");
    const mode=name.startsWith("paper");
    for(let i=0;i<words.length;i++){
      const x=i%w,y=(i/w)|0;
      const frame=x%431>=423||y%681>=672;
      const border=x%431<10||x%431>408||y%681<12||y%681>657;
      const text=(x%431<210&&y%681<276)&&(x%21>7&&y%35>10);
      let value=(frame||text)?0:(border||mode||x%431+y%681<500)?255:((x+y*5)%9<2?53:218);
      if(!border&&!mode&&x%431>150&&y%681>423)value=((x>>4)*23+(y>>3)*39)&255;
      const r=color?((x>>2)*13+(y>>3)*11)&255:value,g=value,b=color?(x^y)%160:value;
      const a=alpha?((x+44*y)%5>2?255:(x+y)%3===1?0:85):255;
      words[i]=r|(g<<8)|(b<<16)|(a<<24);
    }
    c.putImageData(image,0,0);
    const blob=type==="image/webp"&&TypeRDesktop.encodeWebp
      ?await TypeRDesktop.encodeWebp(canvas,alpha?1:.86)
      :await new Promise(r=>canvas.toBlob(r,type,alpha?1:.86));
    if(blob?.type!==type)throw Error("Could not encode "+name);
    const handle=await benchDirectory.getFileHandle(name,{create:true});
    const stream=await handle.createWritable();
    await stream.write(blob);await stream.close();
  }
}
async function openPictures({names,reference=false,describe=false,cpu=false}){
  const PS=TypeRPhotoshop,desk=TypeRDesktop;
  const result={};
  if(reference)desk.readPicture=null;
  for(const name of names){
    const h=await benchDirectory.getFileHandle(name);
    let native=false;
    const read=desk.readPicture;
    if(read)desk.readPicture=async(...args)=>{
      const decoded=await read(...args);
      native=!!decoded;
      return decoded;
    };
    const t0=performance.now();
    const file=await (desk.openSource?.(h)||h.getFile());
    const fetched=performance.now();
    const doc=await PS.ops.openBlob(file,file.name,undefined,h);
    const open=performance.now();
    if(read)desk.readPicture=read;
    const layer=doc.state.layers[0];
    const c=layer.bitmap.getContext("2d");
    const pixels=c.getImageData(0,0,doc.width,doc.height).data;
    const rendered=performance.now();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",pixels)),v=>v.toString(16).padStart(2,"0")).join("");
    result[name]={ms:open-t0,fetchMs:fetched-t0,displayMs:rendered-t0,hash,dimensions:[doc.width,doc.height],dpi:doc.resolution,bytes:file.size,native};
    if(cpu&&name.endsWith(".jpg")){
      // Chromium can interpolate YUV on the GPU. Also record its normal CPU
      // readback as an exact reference, outside the timed open interval.
      const image=new Image(),url=URL.createObjectURL(file);
      try{
        image.src=url;await image.decode();
        const canvas=PS.newCanvas(doc.width,doc.height);
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        ctx.drawImage(image,0,0);
        const data=ctx.getImageData(0,0,doc.width,doc.height).data;
        const hash=await crypto.subtle.digest("SHA-256",data);
        result[name].cpuHash=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
        let different=0,maximum=0,total=0;
        for(let i=0;i<data.length;i++){
          const error=Math.abs(data[i]-pixels[i]);
          if(error)different++;
          maximum=Math.max(maximum,error);
          total+=error;
        }
        result[name].cpuVsDisplay={different,maximum,average:total/data.length};
        canvas.width=canvas.height=0;
      }finally{URL.revokeObjectURL(url);}
    }
    if(describe){
      const blob=new Blob([pixels]);
      result[name].pixels=await new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(",")[1]);f.readAsDataURL(blob);});
    }
    PS.ops.closeDoc(doc);
    await new Promise(resolve=>requestAnimationFrame(resolve));
  }
  return result;
}
module.exports={names,makePictures,openPictures};
