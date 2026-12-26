"use strict";
module.exports=function levelsScene({w,h,mode="color",type="all",dx=0,dy=0}){
  const PS=TypeRPhotoshop,ops=PS.ops;
  const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d",{willReadFrequently:true});
  const image=ctx.createImageData(w,h);
  const mono=mode.startsWith("gray"),transparent=mode.endsWith("alpha");
  for(let i=0,k=0;i<w*h;i++,k+=4){
    const x=i%w,y=i/w|0,r=(x*5+y*19+(x*y&31))&255;
    image.data[k]=r;
    image.data[k+1]=mono?r:(r+x*5)&255;
    image.data[k+2]=mono?r:(r+y*7)&255;
    image.data[k+3]=transparent?(i*77+y)&255:255;
  }
  ctx.putImageData(image,0,0);
  const layer=PS.newRaster("Artwork",{bitmap:canvas,dx,dy});
  const doc=ops.addDoc({name:"Levels",path:"new://levels",width:w,height:h,resolution:300,layers:[layer]});
  const l=Math.floor(w*.12),r=Math.ceil(w*.91),t=Math.floor(h*.12),b=Math.ceil(h*.87);
  if(type==="rect")ops.rectangle(l,t,r,b);
  if(type==="small")ops.rectangle(l,t,l+Math.min(w-l,192),t+Math.min(h-t,400));
  if(type==="mask"||type==="outside"||type==="stripes"){
    const mw=r-l,mh=b-t,mask=new Uint8Array(mw*mh);
    for(let i=0;i<mask.length;i++){
      const x=i%mw,y=i/mw|0;
      if(type==="stripes"?((x+3*y)%6===1):((x-mw/2)**2+(y-mh/2)**2<Math.min(mw,mh)**2*.23))
        mask[i]=1;
    }
    const selection=ops.maskSelection(mask,mw,mh,type==="outside"?w+2:l,t,"mask");
    ops.quietSelection(selection,"Mask");
  }
  const lookup=(i,separate=false)=>{
    const map=offset=>Uint8Array.from({length:256},(_,j)=>Math.max(0,Math.min(255,Math.round((j-20)*(1+i/23)+offset))));
    const master=map(5);
    return separate?[map(0),master,map(37)]:[master,master,master];
  };
  const read=c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data;
  return {doc,layer,lookup,read};
};
