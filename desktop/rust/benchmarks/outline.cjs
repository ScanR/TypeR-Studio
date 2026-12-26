"use strict";
// A mask with lettering-like verticals, round counters and disconnected ink.
// Geometry is identical even when the host platform's glyph rasterizer differs.
module.exports=async function outlines(){
  const T=TypeROutline;
  const w=484,h=407;
  const masks=Array.from({length:36},(_,k)=>{
    const pixels=new Uint8Array(w*h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const a=x-234-(y-130)*.14,b=y-200,c=y-136-k;
      const d=(a*a*.8+b*b);
      const counters=a*a*2.7+c*c*2;
      if(d<33000+k*70 && !(counters<6900||(counters>10500&&d<24100)))pixels[y*w+x]=255;
      if((x-118-k)**2+(y-290+k)**2<1277||((x+3*y)%53===0&&(a>100&&d<33500)))pixels[y*w+x]=178;
      if(x>65&&x<119&&y>111&&y<312)pixels[y*w+x]=219;
    }
    return pixels;
  });
  const start=performance.now(),contours=masks.map(m=>T.trace(m,w,h,{tolerance:1.1,reach:8,angle:.75,speck:6}));
  const traced=performance.now();
  const hits=[];
  for(const path of contours){
    if(!path.length)throw Error("Empty SFX outline");
    for(let i=0;i<60;i++)hits.push(T.nearest(path,i*77%418,i*97%394));
  }
  const done=performance.now();
  // Handle coordinates are persisted in fractions of a pixel. Include each
  // handle and each hit in the comparison, ignoring numeric noise below 1e-5.
  const sample=JSON.stringify({contours,hits:hits.map(p=>[p.x,p.y])},(_,v)=>typeof v==="number"?Math.round(100000*v)/100000:v);
  const bytes=new TextEncoder().encode(sample);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms:done-start,traceMs:traced-start,nearestMs:done-traced,hits:hits.length,nodes:contours.flat().reduce((n,c)=>n+c.length,0),hash};
};
