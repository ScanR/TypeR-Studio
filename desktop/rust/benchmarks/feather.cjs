"use strict";
module.exports=async function contour(){
  const code=await(await fetch("photoshop.js")).text(),PS=TypeRPhotoshop;
  const first=code.indexOf("  const canFilter ="),end=code.indexOf("  const softened =",first);
  if(first<0||end<0)throw Error("Feather function missing");
  const blur=Function("newCanvas",code.slice(first,end)+"\nreturn blurAlpha")(PS.newCanvas);
  const c=PS.newCanvas(1800,2400),ctx=c.getContext("2d",{willReadFrequently:true});
  for(let i=0;i<18;i++){
    ctx.fillRect(i*757%1500,i*983%2111,i*59%190+75,i*81%240+125);
  }
  const metrics=[];
  for(const size of [1.5,4,36]){
    const start=performance.now(),next=blur(c,size);
    const data=next.getContext("2d").getImageData(0,0,c.width,c.height).data;
    const ms=performance.now()-start;
    let sum=0,selected=0;
    for(let i=3;i<data.length;i+=4){sum+=data[i];if(data[i]>=128)selected++;}
    metrics.push({size,ms,sum,selected});
    next.width=next.height=1;
  }
  return metrics;
};
