"use strict";
// Compare complete, paired reports from this invocation, in series.
// node benchmarks/suite.cjs 5 reports/suite [name...]
const {spawnSync}=require("node:child_process");
const fs=require("node:fs"),path=require("node:path");
const root=path.resolve(__dirname,"..");
function runSuite([count="3",directory="reports/suite",...names],run=spawnSync){
  const runs=Number(count),out=path.resolve(directory);
  if(!Number.isSafeInteger(runs)||runs<1)throw Error("Use a positive run count");
  const jobs=["launch","cadence","chapter","open","pictures","scan","panel","reading","save","batch","archive","rar","session","tabs","editor"];
  const wanted=names.length?[...new Set(names)]:jobs;
  const workloads=Object.keys(require("./workloads.cjs"));
  for(const name of wanted)if(!jobs.includes(name)&&!workloads.includes(name))throw Error("Unknown benchmark "+name);
  fs.mkdirSync(out,{recursive:true});
  // A killed process may leave a partial report, or none at all. Never
  // substitute an old file, even when reusing the same output directory.
  const temp=fs.mkdtempSync(path.join(out,".run-"));
  // Publish the exact run plan before starting any child. Old JSON files
  // can stay in this folder but must never fill a hole after a crash.
  const id=require("node:crypto").randomUUID();
  const planned=wanted.filter(name=>jobs.includes(name)||!wanted.includes("editor"));
  const index=path.join(temp,"suite.index");
  fs.writeFileSync(index,JSON.stringify({run:id,jobs:planned})+"\n");
  fs.renameSync(index,path.join(out,"suite.index"));
  const files=[];
  let failed=false;
  for(const name of planned){
    const single=!jobs.includes(name);
    const script=single?"editor":name==="rar"?"archive":name;
    const iterations=name==="launch"?2*runs+1:runs;
    const extra=single?[name]:name==="rar"?["--rar"]:[];
    const file=path.join(temp,name+".json");
    const start=Date.now(),log=fs.openSync(path.join(out,name+".log"),"w");
    let status;
    try{
      const result=run(process.execPath,[path.join(__dirname,script+".cjs"),String(iterations),file,...extra],
        {cwd:root,stdio:["ignore",log,"inherit"]});
      if(result.error)console.error(result.error.message);
      status=result.status;
    }finally{fs.closeSync(log);}
    const ok=status===0&&fs.existsSync(file);
    console.log(name,ok?"ok":"failed",Math.round((Date.now()-start)/1000)+" s");
    failed ||= !ok;
    if(!fs.existsSync(file))continue;
    const data=JSON.parse(fs.readFileSync(file,"utf8"));
    const cases=single?[name]:name==="editor"?workloads:(name==="panel"||name==="reading")?require("./"+name+".cjs").containers:
      name==="save"?["color","mono","gray"]:[""];
    data.suite={run:id,iterations,cases,status};
    if(process.platform==="linux")data.suite.memory="cgroup-v2-anon+shmem";
    fs.writeFileSync(file,JSON.stringify(data,null,2)+"\n");
    const destination=path.join(out,name+".json");
    fs.renameSync(file,destination);
    files.push(destination);
  }
  fs.rmdirSync(temp);
  if(!files.length)return 2;
  const verdict=run(process.execPath,[path.join(__dirname,"verdict.cjs"),...files],{cwd:root,stdio:"inherit"});
  return failed?2:verdict.status??2;
}
module.exports={runSuite};
if(require.main===module)process.exitCode=runSuite(process.argv.slice(2));
