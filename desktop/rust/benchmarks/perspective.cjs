"use strict";
module.exports=function run(picture){
  const w=780,h=440,lean=0.1;
  const output={};
  for(const kind of ["comic","text","grid","blank"]){
    const gray=picture({kind,w,h,lean});
    const start=performance.now();
    const plane=TypeRPerspective.detect(gray,w,h,{lean});
    const first=performance.now();
    const other=TypeRPerspective.detect(gray,w,h,{lean:lean+Math.PI/2});
    const stop=performance.now();
    const project=p=>p&&({found:p.found,
      corners:TypeRPerspective.zoneOn(p,{left:0,top:0,right:w,bottom:h},lean)});
    output[kind]={ms:first-start,otherMs:stop-first,plane:project(plane),other:project(other)};
  }
  return output;
};
