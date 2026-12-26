"use strict";
module.exports=function paperScene({w=257,h=136,kind="white",variant=0,grid=false,seed=89}={}){
  const area=new Uint8Array(w*h),rgba=new Uint8ClampedArray(w*h*4);
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>8)/16777216;
  const cw=grid?202:w,ch=grid?110:h;
  const left=variant===1?0:Math.min(51,Math.round(cw*.23));
  const top=variant===2?0:Math.min(47,Math.round(ch*.25));
  const right=variant===3?cw:Math.round(cw*.81);
  const bottom=variant===4?ch:Math.round(ch*.79);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x;
    const u=x%cw,v=y%ch;
    const style=grid?["white","flat","shade","mesh","rule","noise","faint","many","gradient","edge","frame","black"][(Math.floor(x/cw)+7*Math.floor(y/ch))%12]:kind;
    const d=Math.max(left-u,u-right,top-v,v-bottom);
    const line=variant===3?(u%9<3):u%16<6;
    const ink=d<=-10&&(v-top)%22>=11&&line;
    const selected=d<=0&&(!["linked","many"].includes(style)||u%29<21&&(v-top)%19<=14);
    if(selected)area[i]=1;
    const shade=style==="shade"||style==="gradient"||style==="linked";
    const delta=style==="gradient"||style==="linked"?0:5*rand()-2.5;
    let r=shade?52+128*u/cw+delta:style==="black"?0:style==="flat"?220:255;
    let g=shade?221-123*v/ch+delta:style==="black"?0:style==="flat"?181:255;
    let b=shade?130+60*((u-cw*.5)/cw)**2+15*(u*v)/(cw*ch):style==="black"?0:style==="flat"?25:255;
    let tone;
    switch(style){
      case "frame":if(Math.abs(d-6)<2)tone=5;else if(d>=9)tone=110;break;
      case "edge":if(v<top+8&&v>=top+4)tone=0;break;
      case "rule":if(Math.abs(v-Math.floor((top+bottom)/2))<=1)tone=77;break;
      case "vertical":if(Math.abs(u-Math.floor((left+right)/2))<=1)tone=44;break;
      case "line":if(v===top-1||u===left-2)tone=5;break;
      case "cross":if(Math.abs(v-u*.51)<2)tone=13;break;
      case "thick":if(Math.abs(v-top-10)<=8)tone=65;break;
      case "dust":if(rand()<.04)tone=195;break;
      case "mesh":if((u+2*v)%7===0&&(v-2*u)%7===0)tone=0;break;
      case "screen":if(u%4<1&&v%4<1&&d>3)tone=202;break;
      case "faint":if((u+v)%6===1&&(u-v)%6===1)tone=241;break;
      case "skew":if((2*u+3*v)%13===2)tone=180;break;
      case "noise":tone=Math.round(rand()*155)+100;break;
      case "seam":if(u>=cw*.56)tone=122;break;
      case "thin":if(v===top+10&&u<left+50)tone=0;break;
      case "ellipse":if(Math.abs(Math.hypot((u-cw*.4)/1.8,v-ch*.5)-ch*.36)<2)tone=7;break;
    }
    const value=ink?(style==="black"?255:7):tone;
    rgba.set([value??r,value??g,value??b,255],i*4);
  }
  return {rgba,full:area,w,h};
};
