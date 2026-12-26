"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const {once}=require("node:events");
const {launch,workspace}=require("./driver.cjs");
const cfg=require("../../src/local-ai.json");
test("Local Generative Fill uses the pinned catalog and handles absent weights",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  const state=await page.evaluate(()=>TypeRDesktop.localAI.status());
  for(const [key,model] of Object.entries(cfg.models)){
    const size=["diffusion","llm","vae"].reduce((n,k)=>n+cfg.files[model[k]].size,0);
    assert.ok([0,cfg.engines[process.platform]?.size].includes(state.models[key].size-size));
    assert.equal(state.models[key].installed,false);
    assert.equal(state.models[key].size,state.models[key].download);
  }
  assert.equal((await page.evaluate(()=>TypeRDesktop.localAI.generate("missing",{model:"flux3-klein",image:new Uint8Array(2),mask:new Uint8Array(1),height:70,width:64}))).kind,"notinstalled");
  assert.equal((await page.evaluate(()=>TypeRDesktop.localAI.install("a","../unknown"))).ok,false);
  assert.deepEqual(await page.evaluate(()=>TypeRDesktop.localAI.remove("../../x")),state);
});
test("FLUX protocol, serialization, progress, failure, cancellation and reuse",async t=>{
  const jobs=new Map(),posts=[];
  let capabilities=0;
  const service=http.createServer(async(req,res)=>{
    const parts=[];
    for await (const chunk of req) parts.push(chunk);
    const route=req.url.replace("/sdcpp/v1/","");
    const reply=obj=>{res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify(obj));};
    if(route==="capabilities"){capabilities++;return reply({});}
    if(route==="img_gen"){
      const body=JSON.parse(Buffer.concat(parts)),id="v"+(jobs.size+1);
      const active=Array.from(jobs.values()).filter(j=>!j.finished).length;
      posts.push({body,active});
      jobs.set(id,{prompt:body.prompt,count:0,finished:false});
      return reply({id});
    }
    const [,id,action]=route.split("/");
    const item=jobs.get(id);
    if(!item){res.writeHead(404);res.end();return;}
    if(action==="cancel") item.cancelled=true;
    if(item.cancelled){item.finished=true;return reply({status:"cancelled"});}
    if(item.prompt==="fail"){item.finished=true;return reply({status:"failed",error:{message:"engine failure"}});}
    if(item.prompt==="stop"||!item.count++)return reply({status:"running",preview:{step:1,total_steps:4}});
    item.finished=true;
    reply({status:"completed",result:{images:[{b64_json:"AAECA/8="}]}});
  });
  const work=workspace();
  let page;
  t.after(async()=>{try{await page?.close();}finally{service.closeAllConnections();service.close();work.remove();}});
  service.listen(0,"127.0.0.1");
  await once(service,"listening");
  page=await launch({...work,env:{TYPER_TEST_SD_PORT:String(service.address().port)}});
  await page.evaluate(()=>{
    const api=TypeRDesktop.localAI;
    window.steps=[];
    api.onProgress(p=>{
      steps.push(p);
      if(p.id==="stop" && p.phase==="step")api.cancel("stop");
    });
    window.runFlux=async (id,model="flux2-klein-4b")=>{
      const result=await api.generate(id,{image:new Uint8Array([0,1,2]),mask:new Uint8Array([3,4,5]),width:65,height:89,model,prompt:id});
      return result.ok?Array.from(result.value):[result.kind,result.message];
    };
  });
  const image=[0,1,2,3,255];
  assert.deepEqual(await page.evaluate(()=>Promise.all([runFlux("test"),runFlux("stop"),runFlux("fail")])),[image,["cancelled","cancelled"],["local","engine failure"]]);
  assert.equal(capabilities,1);
  assert.deepEqual(await page.evaluate(()=>runFlux("other","flux3-klein")),image);
  assert.equal(capabilities,2);
  assert.ok(posts.every(j=>j.active===0));
  const {body}=posts.at(-1);
  assert.equal(body.sample_params.sample_steps,8);
  assert.equal(body.width,64);
  assert.equal(body.height,96);
  assert.equal(body.init_image,"AAEC");
  assert.deepEqual(body.ref_images,["AAEC"]);
  assert.equal(body.mask_image,"AwQF");
  assert.equal((await page.evaluate(()=>steps.filter(s=>s.phase==="start"))).length,4);
  assert.ok(Array.from(jobs.values()).some(j=>j.cancelled));
});
