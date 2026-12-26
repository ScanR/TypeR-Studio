"use strict";
// Downloads the normal SHA-256-pinned local models in a disposable profile.
// Verify that a second launch can infer with all worker network access denied.
const fs=require("node:fs"),path=require("node:path");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const models=process.argv.length>2?process.argv.slice(2):["typer","safink","lama"];
const run=async engine=>{
  const lama=engine==="lama";
  const worker=new Worker(lama?"lama-worker.js":"textmask-worker.js",{name:engine});
  const w=512,h=512;
  const canvas=document.createElement("canvas");
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,w,h);
  ctx.strokeStyle="#000";ctx.lineWidth=4;
  ctx.beginPath();ctx.ellipse(255,235,174,128,0,0,2*Math.PI);ctx.stroke();
  ctx.font="bold 34px sans-serif";
  ctx.textAlign="center";ctx.fillStyle="#000";
  ctx.fillText("TYPER",255,227);ctx.fillText("STUDIO !",255,271);
  const input=ctx.getImageData(0,0,w,h).data;
  const mask=new Uint8Array(w*h);
  for(let y=187;y<285;y++)mask.fill(1,y*w+165,y*w+345);
  const start=performance.now();
  let download=0;
  try{
    const result=await new Promise((resolve,reject)=>{
      worker.onerror=e=>reject(Error(engine+": "+e.message));
      worker.onmessage=({data})=>{
        if(data.error)reject(Error(engine+" "+JSON.stringify(data.error)));
        else if(data.progress)download=Math.max(download,data.progress.loaded||0);
        else resolve(data);
      };
      worker.postMessage(lama?{id:1,image:input.buffer,mask:mask.buffer}:{width:w,height:h,data:input,confidence:.25});
    });
    let count=0,touched=0,bytes=0;
    if(lama){
      const image=new Uint8Array(result.image);
      bytes=image.length;
      for(let i=0;i<mask.length;i++){
        const j=i*4;
        if(image[j+3]!==255||image[j]!==image[j+1]||image[j]!==image[j+2])throw Error("Non-grayscale pixel");
        if(image[j]!==input[j]){
          if(!mask[i])throw Error("Pixel outside mask");
          touched++;
        }
      }
    }else{
      count=result.count;
      if(result.mask){bytes=result.mask.length;touched=result.mask.reduce((n,v)=>n+(v>0),0);}
      else for(const block of result.blocks){bytes+=block.mask.length;touched+=block.mask.reduce((n,v)=>n+(v>0),0);}
    }
    const keys=await (await caches.open("typer-models-1")).keys();
    return {engine,ms:performance.now()-start,device:result.device,count,bytes,touched,download,files:keys.length};
  }finally{worker.terminate();}
};
(async()=>{
  const work=workspace(),first={};
  try{
    for(const offline of [false,true]){
      if(offline){
        const dir=path.join(work.profile,"fixtures");
        fs.mkdirSync(dir,{recursive:true});
        const source=fs.readFileSync(path.resolve(__dirname,"../../../web/onnx-worker.js"),"utf8");
        fs.writeFileSync(path.join(dir,"onnx-worker.js"),"self.fetch=async()=>{throw Error('Network disabled for offline inference')};\n"+source);
      }
      const app=await launch(work);
      try{
        for(const name of models){
          console.log(offline?"offline":"initial",name);
          const result=await app.evaluate(run,name,300000);
          console.log(result);
          assert.ok(result.touched>0&&result.bytes>0&&result.files>=3);
          if(name!=="lama")assert.ok(result.count>0);
          if(offline){
            for(const k of ["bytes","count","touched"])assert.equal(result[k],first[name][k],k);
          }else first[name]=result;
        }
      }finally{await app.close({keepStore:!offline&&Object.keys(first).length===models.length});}
    }
  }finally{work.remove();}
})().catch(err=>{console.error(err);process.exitCode=1;});
