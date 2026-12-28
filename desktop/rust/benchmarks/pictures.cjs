"use strict";
const {start,workspace,monitor,wait}=require("./common.cjs");
const {prepare}=require("../tests/chapter.cjs");
const {names,makePictures,openPictures}=require("../tests/pictures.cjs");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const runs=Number(process.argv[2]||3),report=path.resolve(process.argv[3]||"reports/pictures.json");
const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
const width=1800,height=2400;
async function run(name,index,model){
  const work=workspace();
  let app,stop;
  try{
    const dir=path.join(work.dir,"chapter");
    fs.mkdirSync(dir);
    for(const file of names)fs.linkSync(path.join(model,file),path.join(dir,file));
    const build=name==="reference"?"rust":name;
    app=await start(build,work.profile);
    await prepare(app,build,dir);
    await wait(2300);
    const mem=app.memory();
    if(mem.processes.some(p=>p.uncertain)||mem.processes.length<4)throw Error("Invalid sample, check process ownership");
    stop=await monitor(mem.processes.map(p=>p.pid));
    const output=await app.evaluate(openPictures,{names,reference:name==="reference"},60000);
    const profile=await stop();stop=null;
    const final=app.memory();
    for(const key of names)assert.deepEqual(output[key].dimensions,[width,height]);
    return {name,index,output,baselineMiB:mem.physical/1048576,peakMiB:profile.peak/1048576,
      cpuMs:(final.cpu_ns-mem.cpu_ns)/1e6,errors:app.problems};
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{work.remove();}}
}
(async()=>{
  const samples=[],source=workspace();
  let first;
  try{
    const model=path.join(source.dir,"chapter");
    fs.mkdirSync(model);
    first=await start("electron",source.profile);
    await prepare(first,"electron",model);
    await first.evaluate(makePictures,{names,width,height},60000);
    const reference=await first.evaluate(openPictures,{names,cpu:true},60000);
    await first.close();first=null;
    fs.mkdirSync(path.dirname(report),{recursive:true});
    for(let i=0;i<runs;i++){
      for(const name of i%2?[...targets].reverse():targets){
        const row=await run(name,i,model);
        console.log(name,i,"ms",names.map(k=>+row.output[k].ms.toFixed(1)).join(", "),Math.round(row.peakMiB),"MiB");
        samples.push(row);
        fs.writeFileSync(report,JSON.stringify({names,width,height,reference,samples},null,2)+"\n");
      }
    }
    for(const key of names){
      const ref=reference[key],cpu=ref.cpuHash||ref.hash;
      if(ref.cpuVsDisplay)console.log(key,"Electron display vs CPU",ref.cpuVsDisplay);
      for(const row of samples){
        const {hash,dpi}=row.output[key];
        assert.equal(dpi,ref.dpi);
        if(row.name==="rust")assert.equal(hash,cpu,"CPU pixels "+key);
        if(row.name==="electron")assert.ok(hash===ref.hash||hash===cpu,"Non-repeatable input "+key);
      }
    }
    assert.ok(samples.every(row=>!row.errors.length));
  }finally{if(first)await first.close();source.remove();}
})().catch(err=>{console.error(err);process.exitCode=1;});
