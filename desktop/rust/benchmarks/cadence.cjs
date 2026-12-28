"use strict";
// Compare the browser's actual presentation callbacks in an idle, visible
// document. Do not emulate frames, move the cursor, or change display settings.
const fs=require("node:fs"),path=require("node:path");
const {start,workspace,wait}=require("./common.cjs");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/cadence.json");
async function measure(){
  const next=()=>new Promise(requestAnimationFrame);
  const delta=[];
  const start=await next();
  let time=start;
  for(let i=0;i<240;i++){
    const current=await next();
    delta.push(current-time);
    time=current;
  }
  delta.sort((a,b)=>a-b);
  return {fps:240000/(time-start),p50Ms:delta[119],p95Ms:delta[227],maxMs:delta[239],over25ms:delta.filter(x=>x>25).length};
}
(async()=>{
  fs.mkdirSync(path.dirname(report),{recursive:true});
  const samples=[];
  const names=process.platform==="darwin"?["electron","rust","system"]:["electron","rust"];
  for(let i=0;i<runs;i++)for(const name of names.slice(i%names.length).concat(names.slice(0,i%names.length))){
    const work=workspace();let app;
    try{
      const env=name==="system"?{TYPER_SYSTEM_REFRESH:"1"}:{};
      app=await start(name==="system"?"rust":name,work.profile,env);
      await wait(1000);
      const data=await app.evaluate(measure);
      const row={index:i,name,...data,errors:app.problems};
      samples.push(row);
      console.log(JSON.stringify(row));
      fs.writeFileSync(report,JSON.stringify({samples},null,2)+"\n");
    }finally{try{if(app)await app.close();}finally{work.remove();}}
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
