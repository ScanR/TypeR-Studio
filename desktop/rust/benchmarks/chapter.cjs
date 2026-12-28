"use strict";
// Import an actual folder, display a closed PSD in Flow, read the whole
// file, then write it under a new name. The picker is outside the clock.
const {start,workspace,wait,monitor}=require("./common.cjs");
const {openChapter,prepare,fixtures}=require("../tests/chapter.cjs");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/chapter.json");
const pages=300;
async function io(){
  const p=TypeRApp.chapterPage("web-file://001.psd");
  const handle=p.handle;
  const worker=new Worker("flow-worker.js");
  await new Promise((ok,no)=>{worker.onmessage=({data})=>data.ready&&ok();worker.onerror=e=>no(Error(e.message));});
  let id=0;
  const preview=async()=>{
    const start=performance.now();
    const packet=await TypeRDesktop.pagePreview?.("picture",handle,null,512);
    const file=packet||await handle.getFile(),ask=packet?"composite":"picture";
    const result=await new Promise((ok,no)=>{
      worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data);
      worker.postMessage({id:++id,ask,file,longest:512},packet?[packet]:[]);
    });
    const ms=performance.now()-start;
    const {bitmap}=result;
    const size=[result.width,result.height,bitmap.width,bitmap.height];
    const c=Object.assign(document.createElement("canvas"),{width:bitmap.width,height:bitmap.height});
    const ctx=c.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(bitmap,0,0);
    bitmap.close();
    const buffer=ctx.getImageData(0,0,c.width,c.height).data;
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",buffer)),v=>v.toString(16).padStart(2,"0")).join("");
    return {ms,size,hash};
  };
  const first=await preview(),repeat=await preview();
  worker.terminate();
  const t0=performance.now();
  const source=await handle.getFile();
  const data=await source.arrayBuffer();
  const readMs=performance.now()-t0;
  const target=await benchDirectory.getFileHandle("result.psd",{create:true});
  const blob=new Blob([data]);
  const t1=performance.now();
  const writer=await target.createWritable({mode:"exclusive"});
  await writer.write(blob);await writer.close();
  const writeMs=performance.now()-t1;
  return {first,repeat,readMs,writeMs,size:data.byteLength};
}
async function run(name,index){
  const temp=workspace();
  let app,stop;
  try{
    app=await start(name,temp.profile);
    const {folder,bytes}=fixtures(temp.profile,pages,1536,2048);
    await prepare(app,name,folder);
    await wait(2300);
    const mem=app.memory();
    if(mem.processes.some(p=>p.uncertain)||mem.processes.length<4)throw Error("Invalid sample, check process ownership");
    stop=await monitor(mem.processes.map(p=>p.pid));
    const chapter=await app.evaluate(openChapter,pages,120000);
    const importMem=await stop();stop=null;
    const after=app.memory();
    stop=await monitor(after.processes.map(p=>p.pid));
    const result=await app.evaluate(io,null,60000);
    const ioMem=await stop();stop=null;
    const final=app.memory();
    assert.equal(result.size,bytes);
    assert.deepEqual(result.first.size,[1536,2048,384,512]);
    assert.equal(result.first.hash,result.repeat.hash);
    assert.ok(fs.readFileSync(path.join(folder,"001.psd")).equals(fs.readFileSync(path.join(folder,"result.psd"))));
    return {name,index,bytes,pages,openMs:chapter.elapsed,firstMs:result.first.ms,repeatMs:result.repeat.ms,hash:result.first.hash,
      readMs:result.readMs,writeMs:result.writeMs,baselineMiB:mem.physical/1048576,
      importPeakMiB:importMem.peak/1048576,ioPeakMiB:ioMem.peak/1048576,cpuOpenMs:(after.cpu_ns-mem.cpu_ns)/1e6,
      cpuIOMs:(final.cpu_ns-after.cpu_ns)/1e6,errors:app.problems};
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{temp.remove();}}
}
(async()=>{
  const samples=[];
  const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(let i=0;i<runs;i++)for(const name of i%2?[...targets].reverse():targets){
    try{
      const data=await run(name,i);console.log(JSON.stringify(data));samples.push(data);
    }catch(error){console.error(name,i,error);process.exitCode=1;}
    fs.writeFileSync(report,JSON.stringify({samples},null,2)+"\n");
  }
  assert.equal(new Set(samples.map(sample=>sample.hash)).size,1,"Preview pixels differ between apps");
})().catch(error=>{console.error(error);process.exitCode=1;});
