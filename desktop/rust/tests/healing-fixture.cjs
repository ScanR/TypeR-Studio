"use strict";
module.exports=function healingSample({w=223,h=219,style="dots",pitch=6,shift=0,seed=5227}={}){
  const n=w*h,mask=new Uint8Array(n),data=new Uint8ClampedArray(n*4);
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  const radius=Math.min(w,h)*.42;
  for(let i=0;i<n;++i){
    const x=i%w,y=i/w|0;
    const dx=x-(w>>1),dy=y-(h>>1),d2=dx*dx+dy*dy;
    const hole=(dx+shift)*(dx+shift)+dy*dy<=Math.max(4,Math.min(19,radius*.19))**2;
    const exterior=d2>radius*radius;
    const u=(x+y*(style==="diamond"))%pitch;
    const v=(y-x*(style==="diamond")+w*pitch)%pitch;
    let r,g,b,a=255,c=237;
    mask[i]=Number(hole);
    switch(style){
      case "dots":case "diamond":c=u<pitch*.42&&v<pitch*.42?45:240;break;
      case "gray":c=187;break;
      case "stripe":c=u<pitch*.28?68:235;break;
      case "letter":c=dx>-15&&dx<14&&Math.abs(dy)<radius*.73?0:255;break;
      case "faded":c=u<=2&&v<=2?66:232;a=rand()<63?127:128;break;
      case "illusion":c=u===0||v===0?162:239;break;
      case "ramp":c=(y*5+x*8)%213+18;break;
      case "noise":c=rand();break;
      case "transparent":a=0;break;
      case "threshold":r=u<3?48:72;g=v<2?216:240;b=v<3?102:127;break;
      case "isolated":c=dx>0?63:216;mask[i]=Number(x<3&&y<20);break;
      case "open":c=y>h*.25?232:(u<3&&v<3?55:234);break;
      case "blank":mask[i]=0;break;
      case "all":mask[i]=255;break;
      case "spotty":mask[i]=rand()<8?255:0;c=u<3&&v<3?85:249;break;
    }
    const p=i*4;
    if(exterior)r=g=b=Math.abs(d2-radius*radius)<w*3?12:85+(x^y)%38;
    if(mask[i])r=g=b=8;
    data[p]=r??c;data[p+1]=g??c;data[p+2]=b??c;data[p+3]=a;
  }
  return {data,mask,width:w,height:h};
};
