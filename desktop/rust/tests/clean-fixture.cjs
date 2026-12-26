"use strict";
module.exports=function dialogue({w=431,h=529,kind="white",seed=5849}={}){
  const PS=TypeRPhotoshop,c=PS.newCanvas(w,h),ctx=c.getContext("2d");
  const cx=Math.floor(.465*w),cy=Math.floor(.413*h);
  const a=Math.floor(w*.184),b=Math.floor(h*.164);
  const image=ctx.createImageData(w,h);
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  for(let y=0,d=0;y<h;y++)for(let x=0;x<w;x++,d+=4){
    const u=(x-cx)/a,v=(y-cy)/b,dx=x-cx,dy=y-cy;
    const dist=u*u+v*v;
    const grain=(kind==="grain"?17:kind==="jpeg"?7:1)*(rand()/256-.5);
    const light=kind==="night"?20:kind==="shade"?157+31*u+8*v:kind==="gradient"?178+24*v:238;
    const border=kind==="night"?221:9;
    let value=dist>=1.14?81+(x+y)%11:dist>1?border:light+grain;
    if(kind==="open"&&dx>0&&Math.abs(dy)<7)value=light;
    if(kind==="open"&&dist>=1.14)value=light;
    if(kind==="art"&&u>.15&&v<-.02&&(u-.52)**2+(v+.40)**2<.119)value=23;
    const line=kind==="heavy"?7:kind==="tiny"?1:3;
    const ink=Math.abs(dx)<a*.53&&Math.abs(dy)<b*.53&&
       ((Math.abs(dx)%17<line&&Math.abs(dy)%23<14)||(Math.abs(dx)%17<10&&Math.abs(dy)%23<line));
    if(ink&&kind!=="blank")value=border;
    if(kind==="noise")value=rand();
    image.data[d]=value;
    image.data[d+1]=value+(kind==="shade"?6:0);
    image.data[d+2]=value+(kind==="shade"?12:0);
    image.data[d+3]=255;
  }
  ctx.putImageData(image,0,0);
  const layer={id:5485,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
    bitmap:c,dx:0,dy:0};
  const doc=PS.ops.addDoc({name:"Letters",path:"new://clean",width:w,height:h,resolution:72,layers:[layer]});
  PS.pagePixels(doc);
  const box={left:cx-.72*a,top:cy-.715*b,right:cx+.72*a,bottom:cy+.745*b};
  const points=[[cx-a*.71,cy-b*.61],[cx+.32*a,cy-.71*b],[cx+.52*a,cy-.32*b],
    [cx+.13*a,cy],[cx+.75*a,cy+.2*b],[cx+.72*a,cy+.71*b],[cx-a*.62,cy+b*.65]];
  const options={click:{x:cx-a*.62,y:cy+.51*b},letter:{x:cx,y:cy},outside:{x:2,y:h-7},box:{box},lasso:{points}};
  return {doc,options};
};
