"use strict";
// Talks only to a child compiled with --features automation over two inherited
// pipes. There is no debug port. A normal release has no test command handler.
const {spawn}=require("node:child_process");
const fs=require("node:fs");
const path=require("node:path");
const readline=require("node:readline");
const {EventEmitter,once}=require("node:events");
const {setTimeout:wait}=require("node:timers/promises");
const {performance}=require("node:perf_hooks");
const os=require("node:os");
const binary=process.env.TYPER_RUST_BIN || path.join(__dirname,"../target/debug",process.platform==="win32"?"typer-studio.exe":"typer-studio");
function timeout(promise,ms,name) {
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error("Timed out after "+ms+" ms, "+name)),ms);
    timer.unref();
  })]).finally(()=>clearTimeout(timer));
}
function workspace() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"typer-rust-"));
  return {dir,profile:path.join(dir,"profile"),remove:()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4})};
}
async function launch({profile,env={},options={},args=[],until="ready",exe=binary,timeoutMs=30000}={}) {
  if (!profile || !path.isAbsolute(profile)) throw Error("Set a temporary profile");
  const extra={...process.env,...env,TYPER_NO_UPDATE:"1",TYPER_USER_DATA:profile,TYPER_RUST_AUTOMATION:JSON.stringify({skip:true,...options})};
  delete extra.ELECTRON_RUN_AS_NODE;
  // Launch Services sets this from Info.plist for an application bundle.
  if(process.platform==="darwin"&&exe.endsWith("/typer-studio")&&!extra.TYPER_ONE_THREAD){
    const settings=require("../scripts/engine.cjs");
    for(const [name,value]of Object.entries(settings))extra[name]=env[name]??value;
  }
  const inbox=new EventEmitter(), pending=new Map(), events=[], problems=[];
  let seq=0,terminal=false;
  const start=performance.now();
  const child=spawn(exe,args,{env:extra,stdio:["pipe","pipe","pipe"]});
  const stopped=once(child,"exit");
  child.stderr.setEncoding("utf8").on("data",s=>{if(process.env.VERBOSE) process.stderr.write(s);});
  child.stdin.on("error",err=>{if(!terminal && err.code!=="EPIPE") problems.push(err.message);});
  child.once("exit",(code,signal)=>{
    terminal=true;
    for(const {reject} of pending.values()) reject(new Error("App exited "+(signal || code)));
    pending.clear();
    inbox.emit("exit",code);
  });
  const reader=readline.createInterface({input:child.stdout});
  reader.on("line",line=>{
    let msg;
    try{msg=JSON.parse(line);}catch{if(process.env.VERBOSE) console.error(line.slice(0,200));return;}
    const {event,data}=msg;
    if (event==="test-result") {
      const pair=pending.get(data.id);
      if(!pair) return;
      pending.delete(data.id);
      if (data.error) pair.reject(new Error(data.error+"\n"+data.stack));
      else if(data.encoded!==undefined) pair.resolve(JSON.parse(data.encoded,(_,v)=>v?.__typerTestNumber?Number(v.__typerTestNumber):v));
      else pair.resolve(data.value);
      return;
    }
    const elapsed=performance.now()-start;
    if(event==="test-log") problems.push(data);
    events.push({event,data,elapsed});
    if (process.env.VERBOSE) console.error(event,JSON.stringify(data)?.slice(0,500));
    inbox.emit(event,data);
  });
  const send=message=>child.stdin.write(JSON.stringify(message)+"\n");
  const ask=(message,ms=30000)=>{
    if(process.platform==="win32"&&message.cmd==="input")message=require("./edge-input.cjs")(message);
    const id=++seq;
    return timeout(new Promise((resolve,reject)=>{
      if(terminal) return reject(new Error("App not running"));
      pending.set(id,{resolve,reject});
      send({...message,id});
    }),ms,JSON.stringify(message).slice(0,120)).finally(()=>pending.delete(id));
  };
  const page={
    child,problems,events,stopped,profile,send,ask,inbox,
    async reload() {
      const ready=page.waitEvent("ready");
      send({cmd:"reload"});
      await ready;
    },
    waitEvent:(name,ms=30000)=>timeout(once(inbox,name).then(([data])=>data),ms,name),
    pick:(...paths)=>ask({cmd:"pick",paths}),
    evaluate:(fn,arg,ms)=>ask({code:typeof fn==="string"?fn:"("+fn+")("+(JSON.stringify(arg)??"undefined")+")"},ms),
    async waitForFunction(fn,arg,{timeout:ms=10000}={}) {
      const end=performance.now()+ms;
      do {
        if(await page.evaluate("Promise.resolve(("+fn+")("+(JSON.stringify(arg)??"undefined")+")).then(Boolean)")) return true;
        await wait(35);
      }while(performance.now()<end);
      throw new Error("No match in "+ms+" ms for "+fn);
    },
    waitForSelector:(selector,opts)=>page.waitForFunction(s=>Boolean(document.querySelector(s)),selector,opts),
    click:selector=>page.evaluate(s=>{const el=document.querySelector(s);if(!el) throw Error(s);el.click();},selector),
    async close({flush=false,keepStore=flush}={}) {
      if(terminal) return;
      if(flush){
        await page.evaluate(()=>window.TypeRSession?.flush?.()).catch(()=>{});
        await wait(450);
      }
      send({cmd:"quit"});
      try{await timeout(stopped,5000,"app exit");}catch(e){child.kill("SIGKILL");throw e;}
      if(!keepStore)page.discardStore();
    },
    discardStore() {
      // WKWebsiteDataStore can remain open until the Cocoa run loop stops.
      // Remove only this test's store in a fresh accessory process.
      if(process.platform==="darwin" && path.basename(exe)==="typer-studio" &&
          path.basename(profile)==="profile" && path.basename(path.dirname(profile)).startsWith("typer-rust-")){
        const cleanup=require("node:child_process").spawnSync(exe,[],{
          env:{...extra,TYPER_RUST_AUTOMATION:'{"cleanup":true}'},timeout:5000,encoding:"utf8"
        });
        if(cleanup.status!==0 || cleanup.stderr?.includes("WebKit test store:"))throw Error(cleanup.stderr||"Cleanup failed");
      }
    }
  };
  try {
    await Promise.race([page.waitEvent(until,timeoutMs), stopped.then(r=>{throw Error("App exited before "+until+": "+r);})]);
    page.bootMs=events.find(e=>e.event===until).elapsed;
    return page;
  }catch(e){await page.close().catch(()=>{});throw e;}
}
module.exports={launch,workspace,timeout,wait};
