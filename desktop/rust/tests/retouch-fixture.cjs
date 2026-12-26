"use strict";
module.exports=function retouchPage(w,h,opaque=false){
  const c=document.createElement("canvas");c.width=w;c.height=h;
  const ctx=c.getContext("2d",{willReadFrequently:true});
  const image=new ImageData(w,h);
  let seed=127;
  for(let i=0;i<image.data.length;i+=4){
    seed=Math.imul(seed,1664525)+1013904223|0;
    image.data[i]=seed&255;image.data[i+1]=seed>>>12&255;image.data[i+2]=seed>>>18&255;
    image.data[i+3]=opaque?255:(i%108<40?0:seed>>>24);
  }
  ctx.putImageData(image,0,0);
  return c;
};
