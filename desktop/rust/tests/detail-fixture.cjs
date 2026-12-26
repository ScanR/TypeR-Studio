"use strict";
module.exports=function screen({w,h,pitch=5,angle=0,mode="dots",strength=38,ink=false}) {
  const part=new ImageData(w,h);
  const mask=new Uint8ClampedArray(part.data.length);
  const page=new Uint8ClampedArray(mask.length);
  let seed=1058;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  const c=Math.cos(angle*Math.PI/180),s=Math.sin(angle*Math.PI/180);
  const wave=v=>Math.cos(v*Math.PI*2/pitch);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const u=x*c-y*s,v=y*c+x*s;
    const dx=x/w,dy=y/h,p=(y*w+x)*4;
    const selected=mode==="edge"?x<w*.45:mode==="sparse"?rand()>220:
      mode==="rim"?x<w*.1||dx>.8||dy<.14||dy>.86:mode==="none"?false:
      mode==="all"?true:mode==="double"?(dx-.25)**2+(dy-.32)**2<.022||(dx-.75)**2+(dy-.71)**2<.032:
      (dx-.5)**2/.075+(dy-.5)**2/.13<1;
    const noise=rand()%17-8;
    let offset=mode==="grain"?noise*4:mode==="lines"?strength*wave(v):mode==="smooth"?0:
      mode==="diamonds"?wave(x)*wave(y)*strength*1.6:
      mode==="block"?((wave(u)+wave(v))>.65?-131:51):
      mode==="triangle"?strength*(wave(u)+wave(u*.5+v*.866)+wave(u*.5-v*.866)):
      mode==="warp"?strength*(wave(u*(1+0.02*dx))+wave(v)):
      mode==="side"&&dx>.47?noise*10:mode==="island"&&dy>.42?0:strength*(wave(u)+wave(v));
    const level=mode==="light"?221:mode==="gradient"?46+162*dy:mode==="island"&&dy>.42?255:145;
    const fg=mode==="grain"?noise:mode==="blurred"?offset*.56:
      mode==="crisp"?offset:mode==="mixed"?noise*1.4:0;
    for(let k=0;k<3;k++){
      const colour=mode==="color"||mode==="paint"?[.72,.88,1.31][k]:1;
      page[p+k]=level*colour+offset*(mode==="paint"?1:colour);
      part.data[p+k]=selected?(ink&&x%31<3?11:(level+fg)*colour):page[p+k];
    }
    part.data[p+3]=rand();page[p+3]=255;
    mask[p+3]=selected?rand()||1:0;
  }
  return {part,page,mask};
};
