"use strict";
// A procedural page: vary tail, ink, halo and fill independently. Avoid
// platform-specific canvas antialiasing so the two apps get identical bytes.
module.exports=function pageOf({kind="ellipse",w=524,h=490,seed=431}={}){
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24)/256;
  const data=new Uint8ClampedArray(w*h*4);
  const x0=w*.48,y0=h*.42,rx=w*.218,ry=h*.246;
  const black=kind==="black",fill=black?24:242,line=black?235:16;
  const bg=kind==="white"||kind==="point"?242:kind==="black"?164:126;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const u=(x-x0)/rx,v=(y-y0)/ry;
    let d=Math.sqrt(u*u+v*v)-1;
    if(kind==="square"||kind==="round"){
      const r=kind==="square"?.025:.31;
      const a=Math.abs(u)-1+r,b=Math.abs(v)-1+r;
      d=Math.sqrt(Math.max(0,a)**2+Math.max(0,b)**2)+Math.min(0,Math.max(a,b))-r;
    }
    if(kind==="shout")d-=.118*Math.abs(2*((Math.atan2(v,u)/Math.PI*10.5+12)%1)-1);
    if(kind==="cloud")d+=.061*Math.cos(Math.atan2(v,u)*16);
    if(kind==="tail"||kind==="spike"||kind==="double"){
      const half=kind==="spike"?.032:.224;
      const sp=Math.max(Math.abs(u-.68*v+.35)-Math.max(.001,half*(1.59-v)),v-1.59,.66-v);
      d=Math.min(d,sp);
    }
    d*=Math.min(rx,ry);
    const edge=kind==="none"?0:kind==="thick"?11:3.47;
    let paper=bg;
    if(kind==="grain")paper+=random()*69;
    if(kind==="grad"||kind==="thin")paper+=Math.floor(u*25-v*7);
    if(kind==="pattern")paper+=((x+y)&7)*15;
    if(kind==="halo"&&d<edge+4)paper=fill;
    let inner=fill;
    if(kind==="shade")inner+=Math.round((u+v)*5);
    let col=d<-1?inner:d<0?inner+(line-inner)*(d+1):d<edge?line:d<edge+1?line+(paper-line)*(d-edge):paper;
    if(kind==="double"&&d>edge+1&&d<edge+6)col=d<edge+4?fill:line;
    if(kind==="spike"&&v>.68&&v<1.53&&Math.abs(u-.68*v+.35)<.027)col=line;
    if(kind==="letters"&&Math.abs(u)<.55&&Math.abs(v)<.45&&(Math.abs(x-x0+1)%15<4||Math.abs(y-y0)%27<5))col=line;
    if(kind==="point"&&y>y0+ry+1&&y<y0+ry+21&&Math.abs(x-x0-(y-y0-ry)*.43)<7*(1-(y-y0-ry)/21))col=16;
    if(kind==="blank")col=255;
    const i=4*(y*w+x);
    data[i]=col;
    data[i+1]=kind==="color"?col-24:col;
    data[i+2]=kind==="color"?col-64:col;
    data[i+3]=255;
  }
  return {data,width:w,height:h,x:x0,y:y0};
};
