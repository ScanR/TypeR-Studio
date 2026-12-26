"use strict";
module.exports=function leakFixture(opts){
  const {w,h,gap,kind="round",x=.44,y=.5,offX=0,offY=0}=opts;
  const cx=w*x,cy=h*y,rx=w*.158,ry=Math.min(w*.18,h*.21);
  const api=TypeRPhotoshop,c=api.newCanvas(w,h),ctx=c.getContext("2d");
  const image=ctx.createImageData(w,h);
  const mw=w+offX,mh=h+offY,mask=new Uint8Array(mw*mh);
  for(let py=0,j=0;py<h;py++)for(let px=0;px<w;px++,j+=4){
    const u=(px-cx)/rx,v=(py-cy)/ry;
    let d=u*u+v*v;
    if(kind==="square")d=Math.max(Math.abs(u),Math.abs(v))**2;
    if(kind==="cloud")d+=.078*Math.cos(13*Math.atan2(v,u));
    const gapAt=kind==="diagonal"?Math.abs((py-cy)-(px-cx)*.74):Math.abs(py-cy);
    const line=d>.96&&d<1.12&&!(u>0&&gapAt<gap/2);
    const ink=kind==="letter"&&Math.abs(u)<.47&&Math.abs(v)<.53&&Math.abs(px-cx)%13<2&&Math.abs(py-cy)%13<6;
    const drawing=kind==="art"&&u>-.27&&u<-.16&&Math.abs(v)<.58;
    const spot=kind==="spot"&&(u+.29)**2+(v+.11)**2<.061;
    const selected=kind==="none"||!(line||ink||drawing||spot);
    const i=py+offY,k=px+offX;
    if(i>=0&&k>=0)mask[i*mw+k]=selected?1:0;
    const value=selected||spot?255:5;
    image.data[j]=value;image.data[j+1]=value;image.data[j+2]=value;image.data[j+3]=255;
  }
  ctx.putImageData(image,0,0);
  const layer={id:5485,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
    bitmap:c,dx:0,dy:0};
  const doc=api.ops.addDoc({name:"Gap",path:"new://gap",width:w,height:h,resolution:72,layers:[layer]});
  const selection={mask:{data:mask,width:mw,height:mh,left:-offX,top:-offY}};
  return {doc,selection,cx,cy,rx,ry};
};
