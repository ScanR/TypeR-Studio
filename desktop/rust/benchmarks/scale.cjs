"use strict";
module.exports=async function scale(){
  const PS=TypeRPhotoshop,ops=PS.ops,out={};
  for(const [name,w,h,nw,nh] of [["quarter",2400,3500,1200,1750],["fit",1800,2400,1380,1840],["grow",1200,1600,1800,2400]]){
    const bitmap=PS.newCanvas(w,h),ctx=bitmap.getContext("2d"),p=ctx.createImageData(w,h);
    for(let i=0;i<w*h;i++){
      const x=i%w,y=i/w|0;
      const v=x%701<3||y%617<3?0:y%617<310&&x%701<355?(x*17+y*103)%256:((x+3*y)%7<2?27:251);
      const n=i*4;p.data[n]=v;p.data[n+1]=v;p.data[n+2]=v;p.data[n+3]=255;
    }
    ctx.putImageData(p,0,0);
    const layer={id:9412,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
      bitmap,dx:0,dy:0};
    const doc=ops.addDoc({name:"resize.png",path:"new://resize-"+name,width:w,height:h,resolution:72,layers:[layer]});
    // The page was opened long before the command in a real session. Let
    // each graphics process finish storing it, as `transform` does too.
    await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,650)));
    try{
      const at=performance.now();
      ops.resizeImage(nw,nh,300);
      const done=performance.now();
      const image=doc.state.layers[0].bitmap;
      if(image.width!==nw||image.height!==nh||doc.resolution!==300)throw Error("Dimensions changed");
      const data=image.getContext("2d").getImageData(0,0,nw,nh).data;
      const pixels=performance.now();
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),b=>b.toString(16).padStart(2,"0")).join("");
      let ink=0;
      for(let i=0;i<data.length;i+=4)ink+=255-data[i];
      out[name]={ms:pixels-at,submitMs:done-at,hash,ink,width:nw,height:nh};
    }finally{ops.closeDoc(doc);}
  }
  return out;
};
