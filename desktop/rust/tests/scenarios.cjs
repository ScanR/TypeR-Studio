// Usage: node tests/scenarios.cjs studio-psd chapter-archives ...
"use strict";
const path=require("node:path");
const os=require("node:os");
const fs=require("node:fs");
const {spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"../../..");
const out=path.resolve(__dirname,"../../test-output/rust/scenarios");
fs.mkdirSync(out,{recursive:true});
const args={
  "font-instances":["/System/Library/Fonts/Supplemental/Skia.ttf",path.join(os.homedir(),"Library/Fonts/CDXAmraam-Italic.ttf")],
  "studio-typography":[path.join(os.homedir(),"Library/Fonts/CDXAmraam-Italic.ttf")],
  "variable-font":[process.env.TYPER_OSWALD||path.join(out,"Oswald.ttf")],
  "textmask-local":["--ui"]
};
let passed=0,failed=0;
for(const name of process.argv.slice(2)){
  if(!/^[a-z0-9-]+$/.test(name))throw Error("Invalid test "+name);
  const start=performance.now();
  const result=spawnSync(process.execPath,["--require",path.join(__dirname,"harness.cjs"),"scripts/test-"+name+".js",...args[name]||[]],{encoding:"utf8",cwd:root,timeout:120000,maxBuffer:8*2**20});
  const log=(result.stdout||"")+"\n"+(result.stderr||"")+(result.error||"");
  fs.writeFileSync(path.join(out,name+".log"),log);
  if(result.status===0)passed++;
  else failed++;
  console.log(result.status===0?"PASS":"FAIL",name,Math.round(performance.now()-start)+"ms",result.status===0?"":log.trim().split("\n").slice(-16).join(" ").slice(0,200));
}
console.log(passed+" passed, "+failed+" failed");
if(failed)process.exitCode=1;
