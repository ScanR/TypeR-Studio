"use strict";
// Save an editable chapter page with 60 dialogues through its real file
// handle. Measure the first write and two saves after changing text only.
const {start,workspace,monitor,wait}=require("./common.cjs");
const {prepare}=require("../tests/chapter.cjs");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const preparePage=async({type})=>{
  const PS=TypeRPhotoshop,{ops}=PS,w=2400,h=3500;
  const name="chapter.psd";
  const handle=await benchDirectory.getFileHandle(name,{create:true});
  const doc=ops.newDocument({name,width:w,height:h,resolution:300,background:"#ffffff"});
  doc.handle=handle;
  const src=PS.newCanvas(w,h),ctx=src.getContext("2d");
  const data=ctx.createImageData(w,h);
  const words=new Uint32Array(data.data.buffer);
  let seed=45;
  for(let n=0;n<words.length;n++){
    const v=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    words[n]=type==="color"?v|0xff000000:0xff000000|((v>>>24)*65793);
  }
  ctx.putImageData(data,0,0);
  const layer=PS.newRaster("Scan",{bitmap:src});
  PS.commitEdit(doc,"Add",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
  let story;
  for(let i=0;i<60;i++)story=ops.newText(180+(i*321%1960),160+(i*319%3280),"Ici, la page "+i+".");
  if(type==="gray")PS.commitEdit(doc,"Gray",{colorMode:PS.GRAYSCALE});
  window.localSave={doc,handle,id:story.id};
  return doc.state.layers.length;
};
async function save(){
  const {doc,id}=window.localSave,{ops}=TypeRPhotoshop;
  const times=[];
  for(let i=0;i<3;i++){
    if(i)ops.setText(id,"Version "+i+".");
    const start=performance.now();
    const okay=await TypeRApp.save();
    times.push(performance.now()-start);
    if(!okay||TypeRPhotoshop.isDirty(doc)){
      const current=doc.history[doc.historyIndex];
      throw Error("Save "+(i+1)+" failed: "+JSON.stringify({okay,active:TypeRPhotoshop.app.doc===doc,
        changes:doc.historyIndex,current:current.id,saved:doc.savedId,stamps:times,
        note:document.querySelector("#toast")?.textContent?.slice(0,180)}));
    }
  }
  return {times,local:!!TypeRPhotoshop.app.files.get(doc.path)?.metadataOnly};
}
async function check(){
  const {doc,handle}=window.localSave;
  const lib=await TypeRPSD.library();
  const file=await handle.getFile(),bytes=await file.arrayBuffer();
  const root=lib.readPsd(bytes,{useRawData:true,skipCompositeImageData:true,skipThumbnail:true});
  const scan=root.children.find(n=>n.name==="Scan");
  const ink=lib.getLayerImageData(scan);
  if(!ink||ink.width!==2400||ink.height!==3500||!root.children.some(c=>c.text?.text==="Version 2."))throw Error("Saved layers");
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",ink.data)),b=>b.toString(16).padStart(2,"0")).join("");
  TypeRPhotoshop.ops.closeDoc(doc);
  return {hash,size:bytes.byteLength,mode:root.colorMode};
}
async function run(name,index,type){
  const temp=workspace();
  let app,stop;
  try{
    app=await start(name,temp.profile);
    const folder=path.join(path.dirname(temp.profile),"chapter");
    fs.mkdirSync(folder,{recursive:true});
    await prepare(app,name,folder);
    const layers=await app.evaluate(preparePage,{type},60000);
    assert.equal(layers,62);
    await wait(2300);
    const before=app.memory();
    if(before.processes.some(p=>p.uncertain)||before.processes.length<4)throw Error("Process tree");
    stop=await monitor(before.processes.map(p=>p.pid));
    const {times,local}=await app.evaluate(save,null,120000);
    const peak=await stop();stop=null;
    const after=app.memory();
    const result=await app.evaluate(check,null,120000);
    assert.equal(fs.statSync(path.join(folder,"chapter.psd")).size,result.size);
    assert.equal(result.mode,type==="gray"?1:3);
    if(name==="rust")assert.equal(local,true);
    assert.deepEqual(app.problems,[]);
    return {name,index,type,layers,...result,times,firstMs:times[0],againMs:(times[1]+times[2])/2,
       baselineMiB:before.physical/1048576,peakMiB:peak.peak/1048576,afterMiB:after.physical/1048576,cpuMs:(after.cpu_ns-before.cpu_ns)/1e6};
  }catch(error){
    if(app?.problems?.length)console.error("Page errors",app.problems.slice(-6));
    throw error;
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{temp.remove();}}
}
(async()=>{
  const runs=Number(process.argv[2]||3),samples=[];
  const report=path.resolve(process.argv[3]||"reports/save.json");
  const types=process.argv.length>4?process.argv.slice(4):["color","mono","gray"];
  const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(let i=0;i<runs;i++)for(const type of types)for(const name of i%2?[...targets].reverse():targets){
    try{
      const data=await run(name,i,type);console.log(JSON.stringify(data));samples.push(data);
    }catch(error){
      console.error(name,i,type,error);
      samples.push({name,index:i,type,error:String(error.message||error)});
      process.exitCode=1;
    }
    fs.writeFileSync(report,JSON.stringify({samples},null,2)+"\n");
  }
  for(const type of types)assert.equal(new Set(samples.filter(s=>s.type===type&&!s.error).map(s=>s.hash)).size,1,"Scan mismatch, "+type);
})().catch(err=>{console.error(err);process.exitCode=1;});
