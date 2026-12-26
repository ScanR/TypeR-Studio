"use strict";
module.exports=async function bubbles(picture){
  const R=window.TypeRReshape;
  const results={},hashes=[];
  const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
  for(const kind of ["round","tail","pattern"]){
    const page=picture({kind,w:1088,h:976});
    const t0=performance.now();
    const m=R.analyze(page,page.x,page.y),t1=performance.now();
    if(m.error)throw Error(kind+" "+m.error);
    const frames=[];
    let shape,r;
    for(let i=0;i<20;i++){
      const before=performance.now();
      const p=R.startParams(m);
      p.box.top+=i*3;p.box.left+=i*5;p.box.bottom-=i;
      shape=R.shapeOf(m,p);r=R.render(m,shape,{quick:true});
      frames.push(performance.now()-before);
    }
    const start=performance.now(),final=R.render(m,shape),ms=performance.now()-start;
    frames.sort((a,b)=>a-b);
    results[kind]={analyzeMs:t1-t0,dragMs:frames.reduce((a,b)=>a+b),p95:frames[18],finalMs:ms,px:final.width*final.height};
    hashes.push(await hash(r.rgba),await hash(final.rgba),await hash(final.covered),await hash(final.gap));
  }
  return {...results,hash:hashes.join("/")};
};
