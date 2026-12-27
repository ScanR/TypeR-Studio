"use strict";
const operators=["source-over","multiply","screen","darken","lighten","exclusion","difference","overlay","hard-light","lighter","soft-light","color-burn","color-dodge","hue","saturation","color","luminosity","source-atop"];
function compose({w,h,seed=326,opaque=false,sw=true,srcSw=true,modes,alpha=1,via="canvas",original=false}){
  let s=seed;
  const rand=()=>((s=Math.imul(s,1664525)+1013904223>>>0)>>>24);
  const bytes=()=>Uint8ClampedArray.from({length:4*w*h},rand);
  const dst=bytes(),src=bytes();
  if(opaque)for(let i=3;i<dst.length;i+=4)dst[i]=255;
  if(opaque==="both")for(let i=3;i<src.length;i+=4)src[i]=255;
  const layer=sw=>{
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    return canvas.getContext("2d",{willReadFrequently:sw});
  };
  const lower=layer(sw),upper=layer(srcSw);
  const pack=a=>{
    let str="";
    for(let i=0;i<a.length;i+=32768)str+=String.fromCharCode(...a.subarray(i,i+32768));
    return btoa(str);
  };
  const result={};
  if(original){result.dst=pack(dst);result.src=pack(src);}
  upper.putImageData(new ImageData(src,w,h),0,0);
  for(const mode of modes){
    let out;
    if(via==="math"){
      out=dst.slice();
      for(let i=0;i<out.length;i+=4)for(let c=0;c<3;c++){
        const a=dst[i+3];
        out[i+c]=a?Math.round(Math.round(a*dst[i+c]/255)*255/a):0;
      }
      if(!TypeRDesktop.blendRgba(out,src,mode,alpha))throw Error("Unsupported blend "+mode);
    }else{
      lower.putImageData(new ImageData(dst,w,h),0,0);
      if(via==="native"){
        if(!TypeRDesktop.composeLayer(lower,upper.canvas,0,0,mode,alpha,null))throw Error("Inactive layer "+mode);
      }else{
        lower.globalCompositeOperation=mode;
        lower.globalAlpha=alpha;
        lower.drawImage(upper.canvas,0,0);
      }
      out=lower.getImageData(0,0,w,h).data;
    }
    result[mode]=pack(out);
  }
  return result;
}
function compare(a,b){
  const n=a.length;
  if(n!==b.length)throw Error("Size mismatch");
  let max=0,raw=0,changed=0,sum=0,small=0,alpha=0;
  let index=0,pre=0;
  for(let i=0;i<n;i++){
    const m=Math.abs(a[i]-b[i]);
    if(m>raw)raw=m;
    if(m!==0)small++;
    const aa=i%4===3?255:a[i|3],bb=i%4===3?255:b[i|3];
    const v=Math.abs(Math.round(a[i]*aa/255)-Math.round(b[i]*bb/255));
    if(v!==0)changed++;
    if(i%4===3)alpha+=v;
    if(v>max){max=v;index=i;}
    sum+=v;
    pre+=v>1;
  }
  return {max,raw,changed,sum,small,alpha,index,pre};
}
module.exports={operators,compose,compare};
async function page({modes,w=130,h=173,sw=false,seed=101,publish=false}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const doc=ops.newDocument({name:"Palette.psd",width:w,height:h,resolution:72,background:"#ffffff"});
  const bytes=raw=>{
    let str="";
    for(let i=0;i<raw.length;i+=32768)str+=String.fromCharCode(...raw.subarray(i,i+32768));
    return btoa(str);
  };
  const make=(offsetX,offsetY,blend,opacity,bg=false)=>{
    const bitmap=PS.newCanvas(w,h),ctx=bitmap.getContext("2d",{willReadFrequently:sw});
    const p=ctx.createImageData(w,h);
    for(let i=0;i<p.data.length;i+=4){
      seed=Math.imul(seed,1664525)+1013904223>>>0;
      p.data[i]=seed&255;p.data[i+1]=seed>>>8&255;p.data[i+2]=seed>>>16&255;
      p.data[i+3]=bg?255:seed>>>24;
    }
    ctx.putImageData(p,0,0);
    return {id:PS.newId(),name:blend,kind:"raster",bitmap,visible:true,isBackground:bg,opacity,blend,dx:offsetX,dy:offsetY};
  };
  const background=make(0,0,"normal",1,true);
  const names={"source-over":"normal","lighter":"linear dodge","color-burn":"color burn","color-dodge":"color dodge","hard-light":"hard light","soft-light":"soft light"};
  const layers=modes.map((mode,i)=>make(i%2?-6:3,i%2?7:-5,names[mode]||mode,i%3===0?.73:i%3===1?1:.56));
  const result={};
  const place=TypeRDesktop.placeLayer;
  let calls=0;
  if(place)TypeRDesktop.placeLayer=(...args)=>{const done=place(...args);if(done)calls++;return done;};
  try{
    for(const [i,mode]of modes.entries()){
      const layer=layers[i];
      if(mode==="source-atop"){layer.blend="normal";layer.clipping=true;}
      const stack=[background,layer];
      if(layer.clipping)stack.splice(1,0,make(0,0,"normal",1));
      ops.setLayers(stack,"Pair",{activeIds:[layer.id]});
      const full=TypeRApp.flattened(doc,null);
      const canvas=PS.newCanvas(w,h);
      const ctx=canvas.getContext("2d",{willReadFrequently:sw});
      const pixels=full.getContext("2d").getImageData(0,0,w,h).data;
      const split=Math.floor(w/2);
      for(const [a,b]of [[0,split],[split,w]])PS.paintDoc(doc,ctx,{screen:true,rect:{left:a,top:0,right:b,bottom:h}});
      const partial=ctx.getImageData(0,0,w,h).data;
      let error=0,different=0;
      for(let j=0;j<pixels.length;j++)if(pixels[j]!==partial[j]){
        error=Math.max(error,Math.abs(pixels[j]-partial[j]));different++;
      }
      const code=bytes(pixels);
      const row={error,different,raw:code};
      if(publish){
        const png=TypeRDesktop.encodeImage?await TypeRDesktop.encodeImage(full,"image/png",1):await new Promise(r=>full.toBlob(r));
        if(!png)throw Error("PNG encoding failed");
        row.png=bytes(new Uint8Array(await png.arrayBuffer()));
        row.psd=bytes(new Uint8Array(await TypeRPSD.write(doc)));
      }
      result[mode]=row;
    }
  }finally{if(place)TypeRDesktop.placeLayer=place;}
  return {calls,result};
}
module.exports.page=page;
