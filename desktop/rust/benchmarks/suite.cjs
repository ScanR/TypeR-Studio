"use strict";
// Run every comparison in series, then list the measures still behind.
// node benchmarks/suite.cjs 5 reports/suite [name...]
const {spawnSync}=require("node:child_process");
const fs=require("node:fs"),path=require("node:path");
const root=path.resolve(__dirname,"..");
const runs=String(Number(process.argv[2]||3));
const out=path.resolve(process.argv[3]||"reports/suite");
const jobs={
  launch:["launch",String(Number(runs)*2+1)],cadence:["cadence",runs],chapter:["chapter",runs],
  open:["open",runs],pictures:["pictures",runs],scan:["scan",runs],save:["save",runs],
  batch:["batch",runs],archive:["archive",runs],rar:["archive",runs,"--rar"],session:["session",runs],
  editor:["editor",runs]
};
const wanted=process.argv.length>4?process.argv.slice(4):Object.keys(jobs);
fs.mkdirSync(out,{recursive:true});
for(const name of wanted){
  const [script,count,...extra]=jobs[name]||["editor",runs,name];
  const begun=Date.now();
  const {status}=spawnSync(process.execPath,[path.join(__dirname,script+".cjs"),count,path.join(out,name+".json"),...extra],
    {cwd:root,stdio:["ignore",fs.openSync(path.join(out,name+".log"),"w"),"inherit"]});
  console.log(name,status===0?"ok":"failed",Math.round((Date.now()-begun)/1000)+" s");
}
process.exitCode=spawnSync(process.execPath,[path.join(__dirname,"verdict.cjs"),out],{cwd:root,stdio:"inherit"}).status;
