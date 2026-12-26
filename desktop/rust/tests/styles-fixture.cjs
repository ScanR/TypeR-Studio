"use strict";
module.exports=function spec(name,i){
  const turn=[0,135,180.17,-83.12,90,280.5][i%6];
  const options={angle:turn,size:[0,1.3,25.79,11,45.21,6][i%6],color:{r:70,g:133,b:225},
    opacity:[100,18,55,78,97,30][i%6],distance:13.6,spread:11*i,choke:7*i,enabled:true,
    blend:i%2?"normal":"multiply",knockout:i%4!==2};
  const get=kind=>{
    if(kind==="gradientOverlay")return{...options,
      style:["linear","radial","reflected","angle","diamond"][i%5],scale:78,reverse:i%2===1,
      stops:[{at:0,r:213,g:75,b:23,a:.87},{at:.6,r:32,g:255,b:206,a:.25},{at:1,r:154,g:89,b:241,a:1}]};
    if(kind==="patternOverlay")return {...options,scale:[100,14,30,120.4,97,170][i%6],
      phase:{x:4.7,y:-21.062},align:false,pattern:{id:"comic pattern",w:31,h:16,
      rgba:btoa(String.fromCharCode(...Uint8Array.from({length:31*16*4},(_,j)=>(j*7.287+11)%256)))}};
    if(kind==="bevel")return{...options,strength:214,altitude:29.3,down:!!(i%2),shadowOpacity:78,
      highlightOpacity:65,highlightColor:{r:240,g:224,b:45},shadowColor:{r:20,g:34,b:128},
      highlightBlend:i%2?"screen":"normal",shadowBlend:i%2?"multiply":"normal"};
    if(kind==="satin")return {...options,invert:i%2===0};
    if(i===4||name==="all")return{...options,additional:[{...options,color:{r:255,g:127,b:91},
      size:16,opacity:13,blend:"normal",angle:-37.2,distance:11}]};
    return options;
  };
  const names=["dropShadow","outerGlow","innerGlow","innerShadow","bevel","satin",
    "gradientOverlay","patternOverlay","colorOverlay"];
  return Object.fromEntries((name==="all"?names:[name]).map(k=>[k,get(k)]));
};
