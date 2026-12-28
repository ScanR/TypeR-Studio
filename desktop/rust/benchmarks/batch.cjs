"use strict";
// Closed, unmodified chapter pages to their PSD subfolder. Include the
// editor's validation, scheduling, reads, and writes. Verify all bytes.
const {start,workspace,monitor,wait}=require("./common.cjs");
const {prepare}=require("../tests/chapter.cjs");
const {sample}=require("../tests/psd-fixture.cjs");
const batch=require("../tests/batch-local.cjs");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const pages=24;
async function run(name,index){
  const temp=workspace();
  let app,stop;
  try{
    app=await start(name,temp.profile);
    const folder=path.join(path.dirname(temp.profile),"chapter");
    fs.mkdirSync(folder,{recursive:true});
    const names=Array.from({length:pages},(_,i)=>String(i+1).padStart(3,"0")+(i%3?".psd":".psb"));
    let bytes=0;
    for(const [i,n]of names.entries()){
      const file=path.join(folder,n);
      sample(file,{w:1200+i,h:1750+i*2,big:n.endsWith("b")});
      bytes+=fs.statSync(file).size;
    }
    await prepare(app,name,folder);
    await wait(2300);
    const before=app.memory();
    if(before.processes.some(p=>p.uncertain)||before.processes.length<4)throw Error("Process tree");
    stop=await monitor(before.processes.map(p=>p.pid));
    const {ms,files,replace}=await app.evaluate(batch,{},120000);
    const peak=await stop();stop=null;
    const after=app.memory();
    assert.equal(files,pages);
    assert.equal(replace,false);
    for(const n of names)assert.ok(fs.readFileSync(path.join(folder,n)).equals(fs.readFileSync(path.join(folder,"PSD",n))),n);
    assert.deepEqual(app.problems,[]);
    return {name,index,pages,ms,bytes,baselineMiB:before.physical/1048576,peakMiB:peak.peak/1048576,
      afterMiB:after.physical/1048576,cpuMs:(after.cpu_ns-before.cpu_ns)/1e6};
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{temp.remove();}}
}
(async()=>{
  const runs=Number(process.argv[2]||3),samples=[];
  const report=path.resolve(process.argv[3]||"reports/batch.json");
  const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(let i=0;i<runs;i++)for(const name of i%2?[...targets].reverse():targets){
    try{
      const data=await run(name,i);console.log(JSON.stringify(data));samples.push(data);
    }catch(error){console.error(name,i,error);process.exitCode=1;}
    fs.writeFileSync(report,JSON.stringify({samples},null,2)+"\n");
  }
  assert.equal(new Set(samples.map(s=>s.bytes)).size,1);
})().catch(err=>{console.error(err);process.exitCode=1;});
