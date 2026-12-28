"use strict";
const {launch,workspace,wait}=require("../tests/driver.cjs");
const {execFileSync}=require("node:child_process");
const path=require("node:path");
const memory=path.join(__dirname,"memory.py");
const sample=(pid,before)=>JSON.parse(execFileSync("python3",[memory,...(pid?[String(pid)]:[])],{encoding:"utf8",input:before&&JSON.stringify(before)}));
const linux=process.platform==="linux"?require("./linux.cjs"):null;
const executables=linux?{
  rust:path.resolve(process.env.CARGO_TARGET_DIR||path.join(__dirname,"../target"),"production/typer-studio"),
  electron:path.resolve(__dirname,"../../test-output/rust/instrumented/electron/typer-studio")
}:{
  rust:path.resolve(__dirname,"../dist",process.arch,"TypeR Studio Bench.app/Contents/MacOS/typer-studio"),
  electron:path.resolve(__dirname,"../../test-output/rust/instrumented/TypeR Studio.app/Contents/MacOS/TypeR Studio")
};
async function start(target,profile,env={}) {
  const group=linux?.make(executables[target],target);
  const before=group?null:sample();
  // Both production applications pick the local system language. An
  // explicit test locale also changes new layers' hyphenation and PSD.
  const command=group?.command||{exe:executables[target]};
  const app=await launch({profile,...command,env:{TYPER_TEST:"1",...env},options:{lang:""}});
  if(group)group.attach(app);
  else{
    // A replacement or extra helper invalidates both the CPU delta and
    // the set being polled for peak memory. Do not mix the two groups.
    let ids;
    app.memory=()=>{
      const result=sample(app.child.pid,before);
      const helpers=result.processes;
      if(helpers.some(p=>p.uncertain)||helpers.length<4)
        throw Error("Ambiguous process set "+JSON.stringify(helpers));
      if(target==="rust"&&![".GPU",".Networking",".WebContent"].every(role=>helpers.some(p=>p.name.endsWith(role))))
        throw Error("Incomplete WebKit set "+JSON.stringify(helpers));
      const key=helpers.map(p=>p.pid).sort((a,b)=>a-b).join(",");
      if(ids&&ids!==key)throw Error("Process set changed from "+ids+" to "+key);
      ids=key;
      return result;
    };
  }
  app.initial={alive:app.events.find(e=>e.event==="alive").elapsed,ready:app.bootMs};
  return app;
}
const {spawn}=require("node:child_process");
const {once}=require("node:events");
async function monitor(pids) {
  if(linux)return linux.monitor(pids);
  const sub=spawn("python3",[path.join(__dirname,"memory.py"),"--sample",...pids.map(String)],{stdio:["pipe","pipe","inherit"]});
  const lines=require("node:readline").createInterface({input:sub.stdout})[Symbol.asyncIterator]();
  const closed=once(sub,"close");
  const ready=await Promise.race([lines.next(),closed.then(()=>({done:true}))]);
  if(ready.value!=="ready")throw Error("Memory sampling unavailable");
  let finished;
  // A failed measurement can be stopped again by a caller's finally.
  return ()=>finished||=(async()=>{
    sub.stdin.end();
    const [row,[status]]=await Promise.all([lines.next(),closed]);
    if(row.done||status!==0)throw Error("Memory sampling failed");
    const result=JSON.parse(row.value);
    if(!result.count||result.missing||result.parts.length!==pids.length||!(result.peak>0))
      throw Error("Incomplete memory samples for "+pids.join(","));
    return result;
  })();
}
// The last sample can fail precisely when a helper has died. Keep
// closing the test instance and its private profile on that path too.
async function finish(work,app,stop){
  try{
    try{if(stop)await stop();}
    finally{if(app)await app.close();}
  }finally{work.remove();}
}
module.exports={start,workspace,wait,monitor,finish};
if(require.main===module) (async()=>{
  for(const name of ["electron","rust"]){
    const tmp=workspace();let app;
    try{
      app=await start(name,tmp.profile);
      const data=await app.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,document.visibilityState,window.TypeRApp?.booted,document.querySelector("dialog.onboard")?.open]);
      await wait(900);
      console.log(name,app.child.pid,app.initial,data,app.memory());
    }finally{if(app)await app.close();tmp.remove();}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
