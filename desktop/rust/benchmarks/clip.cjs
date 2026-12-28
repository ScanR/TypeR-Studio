"use strict";
// Include the real import worker, database, crop, PNGs and thumbnails.
// Chromium and WebKit may compress identical scanlines differently.
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {createHash}=require("node:crypto");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {write}=require("../tests/vectors.cjs");
const count=14;
function source(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"typer-clip-"));
  try{return write(path.join(dir,"ink.db"),count).toString("base64");}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
}
async function clip(base64,n){
  const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0)).buffer;
  const images=[];
  const start=performance.now();
  const worker=window.TypeRDesktop?.createMaterialWorker?.()||new Worker("csp-worker.js");
  try{
    await new Promise((ok,no)=>{
      worker.onmessage=({data})=>{
        if(data.type==="material")images.push(data);
        if(data.type==="done")ok();
        if(data.type==="error"||data.type==="skipped")no(Error(JSON.stringify(data)));
      };
      worker.onerror=e=>no(Error(e.message));
      worker.postMessage({id:42,op:"import",files:[{name:"Ink.clip",bytes}]},[bytes]);
    });
  }finally{worker.terminate();}
  const ms=performance.now()-start;
  if(images.length!==n)throw Error("Imported "+images.length+" of "+n+" layers");
  window.__typerClipImages=images;
  return {ms,layers:images.length,pixels:images.reduce((s,v)=>s+v.width*v.height,0)};
}
async function verify(app){
  // Read back the small compressed files after sampling CPU and memory.
  const rows=await app.evaluate(async()=>{
    async function read(file){
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(bytes.toBase64)return bytes.toBase64();
      let text="";
      for(let i=0;i<bytes.length;i+=16384)text+=String.fromCharCode(...bytes.subarray(i,i+16384));
      return btoa(text);
    }
    const rows=[];
    for(const {name,group,width,height,png,thumb}of window.__typerClipImages)
      rows.push({name,group,width,height,png:await read(png),thumb:await read(thumb)});
    delete window.__typerClipImages;
    return rows;
  },null,30000);
  if(rows.length!==count)throw Error("Missing Clip Studio images");
  const digest=createHash("sha256");
  for(const {name,group,width,height,png,thumb}of rows){
    digest.update(JSON.stringify([name,group,width,height]));
    for(const [index,bytes] of [png,thumb].entries()){
      const image=PNG.sync.read(Buffer.from(bytes,"base64"),{checkCRC:true});
      if(!index&&(image.width!==width||image.height!==height))throw Error("Wrong material dimensions");
      if(index&&Math.max(image.width,image.height)!==96)throw Error("Wrong thumbnail size");
      digest.update(JSON.stringify([image.width,image.height])).update(image.data);
    }
  }
  return digest.digest("hex");
}
module.exports={script:"("+clip+")("+JSON.stringify(source())+","+count+")",verify};
