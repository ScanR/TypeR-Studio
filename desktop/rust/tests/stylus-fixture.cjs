"use strict";
// A deterministic set of supported pressure curves, inputs, and tip orders.
// Include a stationary click, a pause and a pen leaving and entering tilt range.
module.exports=function stylusFixture(code,extra=false){
  let seed=code+11;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
  const bytes=n=>Uint8Array.from({length:n},rand);
  const shape=(w,h,mode)=>({width:w,height:h,alpha:bytes(w*h),
    gray:mode===1?bytes(w*h):null,rgb:mode===2?bytes(w*h*3):null});
  const kind=code%6,route=(code/6)|0;
  const count=route%4;
  const curve=[[.82,.8],[.16,.5],[1,1],[0,.3],[.75,.7]];
  const effect={pressure:{min:.15,curve},tilt:{min:.23},random:{min:.67},
    velocity:{min:.2,curve:[[.3,.7],[.3,.4],[.7,.1]]}};
  const s={
    size:25+2*kind,angle:route*37-122,angleBy:{random:.62,line:route%2===1},thickness:.87,
    thicknessAlong:kind%2===1,opacity:.94,hardness:(route*13%81)/100+.16,antialias:code%3,flow:.73,
    flipH:(code+1)%3,flipV:route%3,tipOrder:kind,ribbon:route%3===2,gap:.13,darken:code%7===1,
    atLeast1:code%2===0,stabilize:route%5===3?0:38,
    dyn:{size:effect,thickness:effect,opacity:effect,flow:effect,texture:effect,gap:effect},
  };
  if(kind%2===1)s.edge={width:3.4,darkness:.4,opacity:.7};
  if(route%3===1){
    s.spray={size:4.7,linked:kind===4,density:4,bias:kind%2?.2:-.7,angle:-62,
      angleBy:{line:route%2===0,center:true,spray:route%2===0,random:.41}};
    s.dyn.spraySize=s.dyn.sprayDensity=effect;
  }
  if(route%5!==3)s.taper={type:(route+kind)%3,in:4.9,out:route%4===2?0:22.3,inRatio:.73,outRatio:.55,
    targets:{size:.15,flow:.77,thickness:.12,gap:.4,texture:.18,spraySize:.4,sprayDensity:.35}};
  const tips=Array.from({length:count},(_,i)=>shape(30+kind+i,35-i*3,(i+kind)%3));
  const brush={settings:s,tips};
  if(route%4!==1)brush.texture={...shape(23,21,route%3),scale:.85,density:.9,mode:["subtract","multiply","compare","outline"][kind%4],
    perDab:route%2===0,emphasize:kind%2===0,invert:kind%3===1,brightness:-.025,contrast:.41,rotate:-85};
  const options={seed:0xc7131fb7-code,color:[21,139,255],sub:[200,79,15],size:18.75+(kind%5)*2,smoothing:code%2===0?17:0};
  const points=[];
  let time=337;
  const n=extra?42:route===0||route===11?1:12;
  for(let i=0;i<n;i++){
    time+=i===4?120:i%5;
    const k=i===7?6:i;
    const x=code%11===3?87.4-k*4:k*5.7-5;
    const y=49+Math.sin(k/1.76)*27;
    points.push([x,y,rand()/243,time,i%3?rand()/252:null]);
  }
  return {brush,options,points};
};
