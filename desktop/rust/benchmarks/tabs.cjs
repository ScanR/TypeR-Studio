"use strict";
// Save, edit and close tabs, then restore the actual surviving page.
const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const {start,workspace,monitor,wait,finish}=require("./common.cjs");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/tabs.json");
const names=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
const count=48;

async function closeTabs(count){
  const {app,ops}=TypeRPhotoshop;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const names=()=>app.docs.map(d=>d.name);
  async function save(){
    // Electron returns immediately. Observe the same committed edit in
    // both hosts, including the last tab when no other pages remain.
    const t=performance.now(),done=TypeRSession.flush();
    while(!app.docs.every(d=>TypeRSession.isKept(d))){
      if(performance.now()-t>60000)throw Error("Unsaved: "+names());
      await wait(1);
    }
    await done;
    return performance.now()-t;
  }
  for(let i=0;i<count;i++){
    ops.newDocument({name:"Page "+(i+1),width:130,height:192,resolution:72,background:"#ffffff"});
    ops.newText(8,9,"Épisode "+i);
  }
  const made=names();
  if(made.length!==count)throw Error("Tabs "+made.length);
  const firstMs=await save();
  const result={initialKeepMs:firstMs};
  for(const [name,keep] of [["alternate",count/2],["last",1]]){
    await wait(100);
    const guard=app.doc;
    if(app.docs.at(-1)!==guard)throw Error("Unexpected active page");
    const chosen=app.docs.filter((d,i)=>d!==guard&&(keep===1||i%2===0));
    const t=performance.now();
    for(const doc of chosen)ops.closeDoc(doc);
    const caption="Saved after "+name;
    ops.newText(54,91,caption);
    if(TypeRSession.isKept(guard))throw Error("Missed edit");
    const flushMs=await save();
    const ms=performance.now()-t;
    const expected=keep===1?made.slice(-1):made.filter((_,i)=>i%2===1);
    if(app.doc!==guard||JSON.stringify(names())!==JSON.stringify(expected))throw Error("Wrong tab or order");
    if(!guard.state.layers.some(layer=>layer.name===caption))throw Error("No caption");
    const action=keep===1?"closeOthers":"closeHalf";
    result[action+"Ms"]=ms;
    result[action+"FlushMs"]=flushMs;
  }
  return {...result,remaining:app.doc.name};
}

async function run(name,index){
  const w=workspace();
  let app,stop;
  try{
    app=await start(name,w.profile);
    await wait(2300);
    const before=app.memory();
    stop=await monitor(before.processes.map(p=>p.pid));
    const {remaining,...timings}=await app.evaluate(closeTabs,count,200000);
    const peak=await stop();stop=null;
    const after=app.memory();
    assert.deepEqual(app.problems,[]);
    await app.close({keepStore:true});app=null;
    app=await start(name,w.profile);
    const restored=await app.evaluate(async()=>{
      await TypeRSession.restoring();
      const {docs,doc}=TypeRPhotoshop.app;
      return {tabs:docs.map(d=>d.name),active:doc?.name,
        lines:doc?.state.layers.filter(l=>l.kind==="text").map(l=>l.params.layerText.textKey)};
    });
    assert.deepEqual(restored,{tabs:[remaining],active:remaining,
      lines:["Épisode "+(count-1),"Saved after alternate","Saved after last"]});
    assert.deepEqual(app.problems,[]);
    return {name,index,...timings,restored,peakMiB:peak.peak/1048576,
      baselineMiB:before.physical/1048576,cpuMs:(after.cpu_ns-before.cpu_ns)/1e6};
  }finally{await finish(w,app,stop);}
}
(async()=>{
  fs.mkdirSync(path.dirname(report),{recursive:true});
  const samples=[];
  for(let i=0;i<runs;i++)for(const name of i%2?[...names].reverse():names){
    const row=await run(name,i);
    assert.deepEqual(row.restored,samples[0]?.restored??row.restored);
    samples.push(row);
    console.log(JSON.stringify(row));
    fs.writeFileSync(report,JSON.stringify({count,samples},null,2)+"\n");
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
