"use strict";
const {sut}=require("../tests/catalog-fixture.cjs");
const {workspace}=require("../tests/driver.cjs");
const path=require("node:path"),z=require("node:zlib");
function file(){
  const temp=workspace();
  try{return z.deflateSync(sut(path.join(temp.dir,"Pinceaux.sut"),{size:1024,n:72,huge:true})).toString("base64");}
  finally{temp.remove();}
}
async function catalog(base64){
  const inflate=chunks=>new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  const bytes=await inflate([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))]);
  const start=performance.now();
  const worker=TypeRDesktop.createMaterialWorker?.()||new Worker("csp-worker.js");
  const results=[];
  try{
    await new Promise((ok,no)=>{
      worker.onerror=e=>no(Error(e.message));
      worker.onmessage=({data})=>{
        if(data.type==="brush")results.push(data);
        if(data.type==="skipped"||data.type==="error")no(Error(data.detail||"Missing brush"));
        if(data.type==="done")ok();
      };
      worker.postMessage({id:56,op:"import",files:[{name:"Pinceaux.sut",bytes}]});
    });
  }finally{worker.terminate();}
  const ms=performance.now()-start;
  if(results.length!==72)throw Error("Missing brushes");
  // CompressionStream implementations need not match. Compare all raw
  // scanlines, including transparent pixels, after the import timer.
  const chunks=[];
  for(const item of results){
    const png=await new Blob([item.thumb]).arrayBuffer(),d=new DataView(png),idat=[];
    for(let i=8;i+12<=d.byteLength;){
      const size=d.getUint32(i);
      if(d.getUint32(i+4)===0x49444154)idat.push(new Uint8Array(png,i+8,size));
      i+=12+size;
    }
    chunks.push(item.name,JSON.stringify([item.notes,item.size]),await inflate(idat));
  }
  const raw=await new Blob(chunks).arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms,count:results.length,bytes:bytes.byteLength,hash};
}
module.exports="("+catalog+")("+JSON.stringify(file())+")";
