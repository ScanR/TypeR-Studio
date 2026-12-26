"use strict";
// Geometry with cut-outs, saddles, speckles, partial alpha and clipped edges.
// All values are integral or use a deterministic recurrence across WebViews.
module.exports=function page(seed,w,h){
  const alpha=new Uint8Array(w*h);
  const x0=w/2,y0=h/2;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const u=(x-x0)/w,v=(y-y0)/h;
    const d=u*u*2+v*v*1.4;
    const r=(x*149+y*197+seed*3+(x*y*17))&255;
    const value=seed%8;
    const ink=value===0?255:value===1?(x+y+seed)%2*255:value===2?r:
      value===3?Math.max(0,Math.min(255,Math.round((.23-Math.abs(d-.25))*768))):
      value===4?((x>>3)^(y>>3))%2*255:
      value===5?((x+3*y)%31<4||d<.081?177:0):
      value===6?(d>.36?0:d>.29?230:d>.21?22:d>.15?148:d>.08?0:255):
      (d<.3?255-(r>>2):(r>>2));
    alpha[y*w+x]=ink;
  }
  return alpha;
};
