"use strict";
module.exports=async function levels(make){
  const {ops}=TypeRPhotoshop;
  const times={},hashes=[];
  const now=()=>performance.now();
  for(const [key,mode,type]of [["rgb","color","all"],["gray","gray","all"],["masked","color","mask"],["crop","gray","small"]]){
    const {doc,lookup,read}=make({w:1800,h:2400,mode,type});
    try{
      const lookups=Array.from({length:24},(_,i)=>lookup(i,mode==="color"&&(i%4)!==0));
      await new Promise(requestAnimationFrame);
      const start=now(),report=ops.levelsBegin();
      if(report.error||TypeRDesktop.beginLevels&&!doc.levels.native)throw Error("Levels not ready "+key);
      const ready=now();
      for(const row of lookups)ops.levelsPreview(row);
      const end=now();
      ops.levelsEnd(lookups.at(-1));
      const saved=now(),bitmap=read(doc.state.layers[0].bitmap);
      const checksum=async arr=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",arr))].map(x=>x.toString(16).padStart(2,"0")).join("");
      hashes.push(await checksum(bitmap));
      hashes.push(await checksum(report.histograms.rgb));
      times[key]={open:ready-start,each:(end-ready)/lookups.length,commit:saved-end,total:saved-start};
      if(key==="rgb"){
        const startGray=now();
        ops.convertColorMode(1);
        times.grayscale=now()-startGray;
        hashes.push(await checksum(read(doc.state.layers[0].bitmap)));
      }
    }finally{ops.closeDoc(doc);}
  }
  return {...times,hash:hashes.join(".")};
};
