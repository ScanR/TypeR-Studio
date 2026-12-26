"use strict";
const path=require("node:path");
const fs=require("node:fs");
const {start,workspace,wait}=require("./common.cjs");
const runs=Number(process.argv[2]||9);
const report=path.resolve(process.argv[3]||"reports/launch.json");
const dwell=Number(process.env.TYPER_BENCH_IDLE||2300);
const names=["electron","rust"];
const totals=[];
const meta={cpus:require("node:os").cpus()[0].model,arch:process.arch,os:require("node:os").release(),dwell};
const median=values=>{
  const sorted=[...values].sort((a,b)=>a-b);
  return Math.round((sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])*5)/10;
};
const summary=()=>{
  const results={};
  for(const name of names){
    const row={};
    for(const mode of ["fresh","reopen"]) {
      const group=totals.filter(item=>item.name===name&&item.mode===mode&&!item.warmup);
      if(!group.length)continue;
      row[mode]={n:group.length};
      for(const field of ["alive","ready","memoryMiB","cpuMs"])row[mode][field]=median(group.map(v=>v[field]));
    }
    results[name]=row;
  }
  return results;
};
async function measure(name,profile,mode,i) {
  const page=await start(name,profile);
  try{
    await wait(dwell);
    const memory=page.memory();
    const settings=await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,document.visibilityState,window.TypeRApp?.booted,TypeRPhotoshop.app.docs.length]);
    if(settings[0]!==1280||settings[1]!==800||settings[3]!=="visible"||!settings[4]||settings[5])throw Error("Nonempty/hidden: "+settings);
    const helpers=memory.processes;
    if(name==="rust" && ![".GPU",".Networking",".WebContent"].every(role=>helpers.some(p=>p.name.endsWith(role))))throw Error("Incomplete WebKit set "+JSON.stringify(helpers));
    if(helpers.some(p=>p.uncertain)||helpers.length<4)throw Error("Ambiguous process set "+JSON.stringify(helpers));
    const result={name,mode,warmup:i<0,index:i,settings,...page.initial,memoryMiB:memory.physical/1048576,cpuMs:memory.cpu_ns/1e6,memory};
    totals.push(result);
    console.log(name,mode,i,Math.round(result.ready)+"ms",Math.round(result.memoryMiB)+"MiB");
    fs.writeFileSync(report,JSON.stringify({meta,summary:summary(),samples:totals},null,2)+"\n");
  }finally{await page.close({keepStore:mode==="reopen" && i!==runs-1});}
}
(async()=>{
  fs.mkdirSync(path.dirname(report),{recursive:true});
  // New processes for both modes. Keep OS caches warm. A separate data store
  // is created per first-launch measurement, shared only for the reopen runs.
  const sticky=Object.fromEntries(names.map(name=>[name,workspace()]));
  try{
    for(let i=-1;i<runs;i++){
      const mode=i<0||i>=Math.floor(runs/2)?"reopen":"fresh";
      for(const name of i%2?[...names].reverse():names){
        const work=mode==="fresh"?workspace():sticky[name];
        try{await measure(name,work.profile,mode,i);}
        finally{if(mode==="fresh")work.remove();}
      }
    }
  }finally{for(const work of Object.values(sticky))work.remove();}
  console.log(JSON.stringify(summary()));
})().catch(err=>{console.error(err);process.exitCode=1;});
