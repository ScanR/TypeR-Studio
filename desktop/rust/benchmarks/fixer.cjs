"use strict";
module.exports=async function fixer(){
  const time=()=>performance.now();
  const inputs=await Promise.all(["wildjess-normal","bangers-400","wildjess-italic","wildjess-bolditalic"].map(async name=>
    (await fetch("../assets/fonts/"+name+".woff2")).arrayBuffer()));
  const ask=(worker,data)=>new Promise((resolve,reject)=>{
    worker.onmessage=e=>e.data?.error?reject(Error("Font operation failed")):resolve(e.data);
    worker.onerror=e=>reject(Error(e.message));
    worker.postMessage(data,data.buffer?[data.buffer]:[]);
  });
  const result={read:0,write:0,bytes:0,letters:0};
  const all=[];
  for(const buffer of inputs){
    let t=time();
    const worker=TypeRDesktop.createFontFixerWorker?.()||new Worker("font-fixer-worker.js");
    try{
      const data=await ask(worker,{buffer});
      result.read+=time()-t;
      if(!data.glyphs.has(65))throw Error("Missing test character");
      const edits=new Map();
      for(let code=65;code<=90;code++){
        const g=structuredClone(data.glyphs.get(code));
        for(const ring of g.contours)for(const p of ring)p.x+=13;
        g.width+=13;
        edits.set(code,g);
      }
      const name={fontFamily:"TypeR Test",fontSubFamily:"Regular",postScriptName:"TypeRTest-Regular",version:"Version 1.0"};
      t=time();
      const out=await ask(worker,{name,edits});
      result.write+=time()-t;
      result.bytes+=out.buffer.byteLength;
      if(worker.backend&&worker.backend!=="rust")throw Error("Skipped Rust codec");
      const again=new Worker("font-fixer-worker.js");
      try{
        const {glyphs}=await ask(again,{buffer:out.buffer});
        result.letters+=glyphs.size;
        for(const [code,{width,contours}]of [...glyphs].sort((a,b)=>a[0]-b[0])){
          all.push([code,width,contours.map(r=>r.map(p=>[p.x,p.y,!!p.onCurve]))]);
        }
      }finally{again.terminate();}
    }finally{worker.terminate();}
  }
  result.ms=result.read+result.write;
  result.hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(all)))),v=>v.toString(16).padStart(2,"0")).join("");
  return result;
};
