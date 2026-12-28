"use strict";
const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const {start,workspace,monitor,wait}=require("./common.cjs");
const {createSession,flushSession,inspectSession}=require("../tests/session-fixture.cjs");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/session.json");
const names=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
const totals=[];
const fixture={w:1800,h:2400,layers:4,steps:64};
async function run(name,index){
  const w=workspace();
  let app,stop;
  try{
    app=await start(name,w.profile);
    await wait(2300);
    const before=app.memory();
    if(before.processes.some(p=>p.uncertain)||before.processes.length<4)throw Error("Process ownership");
    stop=await monitor(before.processes.map(p=>p.pid));
    const saved=await app.evaluate("(async()=>{("+createSession+")("+JSON.stringify(fixture)+");return ("+flushSession+")();})()",null,120000);
    const peak=await stop();stop=null;
    const after=app.memory();
    const ref=await app.evaluate(inspectSession);
    assert.ok(ref.shared&&ref.dirty&&ref.paint===fixture.steps&&ref.hashes.length===fixture.layers);
    assert.deepEqual(app.problems,[]);
    await app.close({keepStore:true});app=null;
    app=await start(name,w.profile);
    const started=performance.now();
    await app.evaluate(async()=>{await TypeRSession.restoring();});
    const readyMs=app.bootMs+performance.now()-started;
    const loaded=app.memory();
    const check=await app.evaluate(inspectSession);
    assert.deepEqual(check,ref);
    assert.deepEqual(app.problems,[]);
    return {name,index,...saved,readyMs,cpuMs:(after.cpu_ns-before.cpu_ns)/1e6,
      startupCpuMs:loaded.cpu_ns/1e6,peakMiB:peak.peak/1048576,
      loadedMiB:loaded.physical/1048576,hashes:ref.hashes,mask:ref.mask,steps:ref.steps};
  }finally{if(stop)await stop();if(app)await app.close();w.remove();}
}
(async()=>{
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(let i=0;i<runs;i++)for(const name of i%2?[...names].reverse():names){
    const sample=await run(name,i);totals.push(sample);
    const {hashes,mask,...rest}=sample;
    console.log(JSON.stringify(rest));
    fs.writeFileSync(report,JSON.stringify({fixture,samples:totals},null,2)+"\n");
    assert.deepEqual(hashes,totals[0].hashes);
    assert.equal(mask,totals[0].mask);
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
