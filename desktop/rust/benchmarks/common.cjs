"use strict";
const {launch,workspace,wait}=require("../tests/driver.cjs");
const {execFileSync}=require("node:child_process");
const path=require("node:path");
const memory=path.join(__dirname,"memory.py");
const sample=(pid,before)=>JSON.parse(execFileSync("python3",[memory,...(pid?[String(pid)]:[])],{encoding:"utf8",input:before&&JSON.stringify(before)}));
const executables={
  rust:path.resolve(__dirname,"../dist",process.arch,"TypeR Studio Bench.app/Contents/MacOS/typer-studio"),
  electron:path.resolve(__dirname,"../../test-output/rust/instrumented/TypeR Studio.app/Contents/MacOS/TypeR Studio")
};
async function start(target,profile,env={}) {
  const before=sample();
  // Both production applications pick the local system language. An
  // explicit test locale also changes new layers' hyphenation and PSD.
  const app=await launch({profile,exe:executables[target],env:{TYPER_TEST:"1",...env},options:{lang:""}});
  app.memory=()=>sample(app.child.pid,before);
  app.initial={alive:app.events.find(e=>e.event==="alive").elapsed,ready:app.bootMs};
  return app;
}
const {spawn}=require("node:child_process");
const {once}=require("node:events");
async function monitor(pids) {
  const sub=spawn("python3",[path.join(__dirname,"memory.py"),"--sample",...pids.map(String)],{stdio:["pipe","pipe","inherit"]});
  const started=once(sub.stdout,"data");
  const done=once(sub,"exit");
  await Promise.race([started,done.then(()=>{throw Error("Memory sampling unavailable");})]);
  return async()=>{
    const result=once(sub.stdout,"data");
    sub.stdin.end();
    const [json]=await result;
    await done;
    return JSON.parse(json);
  };
}
module.exports={start,workspace,wait,monitor};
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
