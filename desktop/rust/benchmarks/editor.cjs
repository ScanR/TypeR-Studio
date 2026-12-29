"use strict";
const path=require("node:path");
const fs=require("node:fs");
const {start,workspace,wait,monitor,finish}=require("./common.cjs");
const workloads=require("./workloads.cjs");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/editor.json");
const cases=process.argv.length>4?process.argv.slice(4):Object.keys(workloads);
const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
const totals=[];
const meta={cpus:require("node:os").cpus()[0].model,arch:process.arch,os:require("node:os").release()};
async function measure(name,task,index) {
  const temp=workspace();
  let app,stop;
  try{
    app=await start(name,temp.profile);
    // Graphics drivers release their start-up memory within two seconds.
    await wait(2300);
    const mem=app.memory();
    stop=await monitor(mem.processes.map(p=>p.pid));
    const result=await app.evaluate(workloads[task],null,150000);
    const profile=await stop();stop=null;
    const final=app.memory();
    if(task==="clip")result.hash=await require("./clip.cjs").verify(app);
    return {name,task,index,result,baselineMiB:mem.physical/1048576,
      peakMiB:profile.peak/1048576,deltaMiB:(profile.peak-mem.physical)/1048576,samples:profile.count,parts:profile.parts?.map(n=>Math.round(n/1048576)),
      cpuMs:(final.cpu_ns-mem.cpu_ns)/1e6,helpers:mem.processes.map(p=>p.name),
      errors:app.problems};
  }finally{await finish(temp,app,stop);}
}
(async()=>{
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(const task of cases) if(!workloads[task])throw Error("Unknown case "+task);
  for(let i=0;i<runs;i++)for(const task of cases){
    for(const name of i%2?[...targets].reverse():targets) {
      try {
        const sample=await measure(name,task,i);
        console.log(task,name,i,Math.round(sample.peakMiB)+"MiB",JSON.stringify(sample.result));
        totals.push(sample);
      }catch(error){
        console.error(task,name,i,String(error).slice(0,200));
        totals.push({task,name,index:i,error:String(error)});
        process.exitCode=1;
      }
      fs.writeFileSync(report,JSON.stringify({meta,checks:"editor-v1",samples:totals},null,2)+"\n");
    }
  }
  for(const {tasks,reason}of require("./editor-checks.cjs").checkImages(totals)){
    console.error(tasks.join("/"),reason);
    process.exitCode=1;
  }
  if(totals.some(o=>o.errors?.length))throw Error("Page errors recorded in "+report);
})().catch(err=>{console.error(err);process.exitCode=1;});
