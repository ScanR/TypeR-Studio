"use strict";
module.exports=function rangeSource(opts){
  const PS=TypeRPhotoshop;
  const {w,h,mode="sampled",invert=false,scale=1,points=0,local=0,fuzz=40,kind="comic",omit=0,mask=false}=opts;
  const image=new ImageData(w,h),data=image.data;
  const inside=mask?new Uint8Array(w*h):null;
  let seed=0x65a97;
  const random=()=>{seed=Math.imul(seed,1664525)+1013904223>>>0;return seed>>>24;};
  for(let y=0,d=0;y<h;y++)for(let x=0;x<w;x++,d+=4){
    let r,g,b,a;
    if(kind==="comic"){
      const k=(x*3+y*7+(x^y)%57)%97;
      r=k<47?255:k<57?0:60+Math.floor(x/21)%35*4;
      g=k<57?r:31+Math.floor(y/15)%47*4;
      b=k<57?r:33+Math.floor((x+y)/57)%32*5;
      a=k<51?255:37+Math.floor((x+y)/9)%219;
    }else if(kind==="grid"){
      const n=(d>>>2)+(opts.at||0);
      r=n&255;g=n>>>8&255;b=n>>>16&255;
      a=255;
    }else if(kind==="ties"){
      r=255;g=255;b=255;a=255;
    }else{
      r=random();g=random();b=random();a=random();
    }
    data[d]=r;data[d+1]=g;data[d+2]=b;data[d+3]=a;
    if(inside)inside[d>>>2]=(x+y)%11?1:0;
  }
  const settings={mode,fuzziness:fuzz,localized:local,points:[],invert};
  if(mode==="sampled"&&kind!=="none"){
    const lab=PS.labRange;
    let range=lab.point(kind==="ties"?[255,255,255]:[147,22,32]);
    if(kind!=="ties"){
      for(const sample of [[21,87,212],[242,185,28],[234.5,118.3,129.2]])range=lab.add(range,sample);
      for(let i=0;i<omit;i++){
        const rgb=i===0?[176,24,41]:[random(),random(),random()];
        range=lab.subtract(range,rgb,fuzz);
        if(i===2)range=lab.add(range,rgb);
      }
    }
    settings.range=range;
    for(let i=0;i<points;i++){
      const tx=kind==="ties"?0:i%5===0?0.5:random()/255*w/scale;
      const ty=kind==="ties"?0:random()/255*h/scale;
      settings.points.push([tx,ty]);
    }
  }
  return {settings,source:{width:w,height:h,image,inside,scale}};
};
