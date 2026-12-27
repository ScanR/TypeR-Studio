"use strict";
module.exports=async function channels(make){
  const desk=window.TypeRDesktop;
  const worker=desk?.createPsdWorker?.()||new Worker("psd-worker.js");
  try{
    await new Promise((ok,no)=>{
      worker.onerror=e=>no(Error(e.message));
      worker.onmessage=({data})=>{if(data.ready)ok();};
    });
    const output={};
    for(const [name,spec]of [["rgb",{gray:false,large:false}],["gray",{gray:true,large:true}]]){
      const layers=100;
      const payload=make({kind:"dense",width:1600,height:2100,layers,...spec});
      const {psd,options}=payload,transfers=[];
      const t0=performance.now();
      const codec=desk?.preparePsd?.(psd,options);
      const schedule=async (node,i)=>{
        if(node.children){
          if(i===-1&&(!codec||!await codec.add(node,transfers,i)))transfers.push(node.imageData.data.buffer);
          for(const [index,child]of node.children.entries())await schedule(child,i===-1?index:1);
        }else{
          if(!codec||!await codec.add(node,transfers,i))transfers.push(node.imageData.data.buffer);
          if(node.mask)transfers.push(node.mask.imageData.data.buffer);
          if(node.realMask)transfers.push(node.realMask.imageData.data.buffer);
        }
      };
      await schedule(psd,-1);
      const pending=codec?.stream?.(transfers);
      if(pending)payload.pending=pending;
      else if(codec)await codec.finish();
      const sent=performance.now();
      const result=await new Promise((ok,no)=>{
        worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data);
        worker.postMessage({id:1,type:"write",payload},transfers);
      });
      const done=performance.now();
      if(codec&&result.packed!==layers+2)throw Error("One or more unpacked layers");
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",result.result)),x=>x.toString(16).padStart(2,"0")).join("");
      output[name]={hash,bytes:result.result.byteLength,ms:done-t0,prepareMs:sent-t0,workerMs:done-sent,overlapped:result.overlapped||0};
    }
    return {...output,hash:output.rgb.hash+"-"+output.gray.hash};
  }finally{worker.terminate();}
};
