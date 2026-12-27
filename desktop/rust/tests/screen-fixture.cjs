"use strict";
module.exports=function screen(pitch,angle,offset=0){
  const c=Math.cos(angle)*1/pitch,s=Math.sin(angle)*1/pitch;
  const profile=Array.from({length:72},(_,k)=>Math.max(0,Math.min(1,.52+(.283-.01*k)*pitch)));
  return {pitch,u:[c,-s,.127+offset],v:[s,c,-.17-offset],profile};
};
