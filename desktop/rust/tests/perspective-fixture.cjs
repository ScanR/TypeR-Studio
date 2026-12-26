"use strict";
// Deterministic grayscale input shared by both engines. No browser path
// rasterization, font substitution, image assets or network requests.
module.exports=function perspectivePage({w,h,kind,lean=0,grid=0}){
  const pixels=new Uint8Array(w*h).fill(252);
  const c=Math.cos(lean),s=Math.sin(lean);
  let seed=341522;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const dx=x-w/2,dy=y-h/2,px=(dx*c+dy*s)/w,py=(-dx*s+dy*c)/h;
    const den=1+(kind==="orthogonal"?0:0.31*px-0.18*py);
    const u=px/den,v=py/den;
    const X=Math.floor(500+u*w),Y=Math.floor(500+v*h);
    const lattice=Math.abs(u*6-Math.round(u*6)),posts=Math.abs(v*6-Math.round(v*6));
    let value=248;
    if(kind==="grid"||kind==="orthogonal"||grid)if(lattice<9/w||posts<10/h)value=30;
    if(kind==="parallel"&&y%27<=2)value=0;
    if(kind==="upright"&&x%31<3)value=0;
    if(kind==="one"&&Math.abs(py+0.125*px)<0.006)value=0;
    if(kind==="text"||kind==="comic"||kind==="sign"){
      const a=X%12,b=Y%28;
      if(a>=0&&b>=0&&a<9&&b<16&&X%74<68&&
        (a<=1||b<=1||b>=14||a>6||((X/12|0)%2===0&&b>=7&&b<=8)))value=33;
    }
    if(kind==="comic"&&(x+y)%5===0&&x%3===0)value=110;
    if(kind==="sign"&&Math.abs(v)>0.375&&Math.abs(v)<0.383)value=29;
    if(kind==="tone"&&(x%5)**2+(y%5)**2<6)value=121;
    if(kind==="noise")value=(seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24;
    if(kind==="ring"&&Math.abs(Math.sqrt(px*px+py*py)-0.25)<0.012)value=11;
    pixels[y*w+x]=value;
  }
  return pixels;
};
