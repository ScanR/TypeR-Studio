// Explicit opt-in. Exercises a real model locally on a synthetic 256px patch.
// All weights and results stay in the private test output directory.
"use strict";
const path=require("node:path");
const fs=require("node:fs");
const assert=require("node:assert/strict");
const {launch}=require("./driver.cjs");
const cfg=require("../../src/local-ai.json");
const profile=path.resolve(__dirname,"../../test-output/rust/flux");
const model=process.argv[2]||"flux2-klein-4b";
assert.ok(Object.hasOwn(cfg.models,model));
const weights=path.join(profile,"local-ai");
async function run(){
  fs.mkdirSync(profile,{recursive:true});
  const page=await launch({profile,env:{TYPER_LOCAL_AI_DIR:weights}});
  let monitor;
  try{
    const state=await page.evaluate(()=>TypeRDesktop.localAI.status());
    assert.ok(state.available);
    console.log("Model",model,state.models[model]);
    const free=()=>{const s=fs.statfsSync(profile);return s.bavail*s.bsize;};
    const partial=fs.existsSync(path.join(weights,"models")) ? fs.readdirSync(path.join(weights,"models"))
      .filter(s=>s.endsWith(".part")).reduce((n,f)=>n+fs.statSync(path.join(weights,"models",f)).size,0) : 0;
    assert.ok(free()-state.models[model].download+partial>5e9,"Not enough free space for test");
    monitor=setInterval(async()=>{
      if(free()<4e9)await page.evaluate(()=>TypeRDesktop.localAI.cancel("install")).catch(()=>{});
    },1500);
    const install=await page.evaluate(async model=>{
      window.progress=[];
      TypeRDesktop.localAI.onProgress(p=>progress.push(p));
      return TypeRDesktop.localAI.install("install",model);
    },model,30*60*1000);
    clearInterval(monitor);
    assert.ok(install.ok,install.message);
    assert.ok(install.value.models[model].installed);
    console.log("Installed",await page.evaluate(()=>progress.at(-1)));
    const result=await page.evaluate(async model=>{
      const w=256,canvas=new OffscreenCanvas(w,w),ctx=canvas.getContext("2d");
      const bytes=async()=>new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
      ctx.fillStyle="#fff";ctx.fillRect(0,0,w,w);
      ctx.fillStyle="#aaa";ctx.fillRect(88,88,80,80);
      const image=await bytes();
      ctx.fillStyle="#000";ctx.fillRect(0,0,w,w);
      ctx.fillStyle="#fff";ctx.fillRect(80,80,96,96);
      const mask=await bytes();
      const start=performance.now();
      const reply=await TypeRDesktop.localAI.generate("draw",{image,mask,width:w,height:w,model,prompt:"Plain white paper, even illumination."});
      if(!reply.ok)throw Error(reply.kind+" "+reply.message);
      const output=await createImageBitmap(new Blob([reply.value],{type:"image/png"}));
      return {ms:performance.now()-start,width:output.width,height:output.height,size:reply.value.length,steps:progress.filter(p=>p.id==="draw")};
    },model,15*60*1000);
    console.log("Result",result);
    assert.deepEqual([result.width,result.height],[256,256]);
    assert.ok(result.size>100);
    assert.ok(result.steps.some(p=>p.phase==="start"));
    const after=await page.evaluate(model=>TypeRDesktop.localAI.remove(model),model,60000);
    assert.equal(after.models[model].installed,false);
    console.log("Test weights removed");
  }finally{clearInterval(monitor);await page.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
