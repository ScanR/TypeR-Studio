"use strict";
module.exports=function generatedPage(w,h,mode="move"){
  const PS=TypeRPhotoshop;
  const page=PS.newCanvas(w,h),picture=PS.newCanvas(w,h),hole=PS.newCanvas(w,h);
  const a=page.getContext("2d",{willReadFrequently:true});
  const b=picture.getContext("2d",{willReadFrequently:true});
  const c=hole.getContext("2d",{willReadFrequently:true});
  let seed=5;
  const unit=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>8)/16777216;
  a.fillStyle="white";a.fillRect(0,0,w,h);
  if(mode!=="plain")for(let i=0;i<64;i++){
    a.fillStyle="rgb("+Math.floor(unit()*242)+",62,"+Math.floor(unit()*193)+")";
    a.fillRect(Math.floor(unit()*w),Math.floor(unit()*h),1+Math.ceil(unit()*w/6),1+Math.ceil(unit()*h/12));
  }
  if(mode==="full")c.fillRect(0,0,w,h);
  else if(mode==="small")c.fillRect(0,2,w,h);
  else if(mode==="border")c.fillRect(0,7,w*.93,h*.71);
  else c.fillRect(Math.ceil(w*.22),Math.ceil(h*.31),Math.ceil(w*.3),Math.ceil(h*.25));
  b.fillStyle="white";b.fillRect(0,0,w,h);
  switch(mode){
    case "scale":b.drawImage(page,0,-8,w*1.05,h*.98);break;
    case "same":case "plain":b.drawImage(page,0,0);break;
    case "scale2":b.drawImage(page,-w*.06,h*.04,w*.91,h*.93);break;
    default:b.drawImage(page,Math.round(w*.035),-Math.round(h*.027));break;
  }
  return {page,picture,hole};
};
