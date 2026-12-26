"use strict";
// Scan closed, layered pages through the actual Photoshop panel APIs. A
// single warm, on-disk fixture keeps font, text and pixels exactly equal.
const {workspace,start,wait,monitor}=require("./common.cjs");
const {fixtures,prepare,openChapter}=require("../tests/chapter.cjs");
const {makeSource}=require("../tests/scan.cjs");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const runs=Number(process.argv[2]||3),report=path.resolve(process.argv[3]||"reports/scan.json");
const pages=Number(process.env.TYPER_BENCH_PAGES||48),n=12,w=1800,h=2400;
async function scan({pages,n}){
  const host=TypeRPhotoshop.host;
  const start=performance.now();
  const fonts=[],text=[];
  const names=Array.from({length:pages},(_,i)=>"web-file://"+String(i+1).padStart(3,"0")+".psd");
  for(const name of names){
    const value=JSON.parse(await host.scanPsdFonts(name));
    if(value.layers?.length!==n)throw Error("Font scan failed for "+name+" "+value.error);
    fonts.push(value.layers.map(l=>[l.layerName,l.runs.map(r=>r.fontPostScriptName),l.antiAlias]));
  }
  const split=performance.now();
  for(const name of names){
    const value=JSON.parse(await host.scanTextShapeRTraining(name));
    if(value.entries?.length!==n)throw Error("Line scan failed for "+name+" "+value.error);
    text.push(value.entries.map(l=>[l.name,l.layerPath,l.visible,l.text]));
  }
  const end=performance.now();
  const bytes=new TextEncoder().encode(JSON.stringify({fonts,text}));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  return {fontsMs:split-start,shapeMs:end-split,ms:end-start,hash,count:fonts.length*n,open:TypeRPhotoshop.app.docs.length};
}
async function run(name,index,model){
  const temp=workspace();
  let app,stop;
  try{
    const folder=path.join(temp.dir,"chapter");
    fs.mkdirSync(folder);
    for(const file of fs.readdirSync(model))fs.linkSync(path.join(model,file),path.join(folder,file));
    app=await start(name,temp.profile);
    await prepare(app,name,folder);
    await app.evaluate(openChapter,pages+1);
    await wait(1000);
    const mem=app.memory();
    if(mem.processes.some(p=>p.uncertain)||mem.processes.length<4)throw Error("Invalid sample, check process ownership");
    stop=await monitor(mem.processes.map(p=>p.pid));
    const result=await app.evaluate(scan,{pages,n},120000);
    const sample=await stop();stop=null;
    const final=app.memory();
    assert.equal(result.open,1);
    assert.deepEqual(app.problems,[]);
    return {name,index,result,baselineMiB:mem.physical/1048576,peakMiB:sample.peak/1048576,
      cpuMs:(final.cpu_ns-mem.cpu_ns)/1e6,errors:app.problems};
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{temp.remove();}}
}
(async()=>{
  const samples=[],source=workspace();
  try{
    const folder=fixtures(source.profile,2,56,59).folder;
    const editor=await start("electron",source.profile);
    const first="001.psd";
    let size;
    try{
      await prepare(editor,"electron",folder);
      size=await editor.evaluate(makeSource,{name:first,w,h,n},30000);
    }finally{await editor.close();}
    assert.equal(size,fs.statSync(path.join(folder,first)).size);
    for(let i=2;i<=pages;i++)fs.linkSync(path.join(folder,first),path.join(folder,String(i).padStart(3,"0")+".psd"));
    fs.mkdirSync(path.dirname(report),{recursive:true});
    const targets=["electron","rust"];
    for(let i=0;i<runs;i++)for(const name of i%2?[...targets].reverse():targets){
      const data=await run(name,i,folder);samples.push(data);
      console.log(name,i,Math.round(data.peakMiB)+" MiB",data.result);
      fs.writeFileSync(report,JSON.stringify({samples,meta:{pages,w,h,n,size}},null,2)+"\n");
    }
    assert.equal(new Set(samples.map(sample=>sample.result.hash)).size,1,"Font or line scans differ");
  }finally{source.remove();}
})().catch(error=>{console.error(error);process.exitCode=1;});
