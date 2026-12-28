"use strict";
// List every measure where Rust does not beat Electron.
// node benchmarks/verdict.cjs reports/suite [--all]
// Accepts report files and folders. The exit code is 1 while one measure
// remains slower or heavier than the reference.
const fs=require("node:fs"),path=require("node:path");
const median=list=>{
  const rows=[...list].sort((a,b)=>a-b),mid=rows.length>>1;
  return rows.length%2?rows[mid]:(rows[mid-1]+rows[mid])/2;
};
// WebKit rounds performance.now() to 1 ms. A measure cannot be told apart
// from the reference below that step, nor below 3% between two medians.
const CLOCK=1,NOISE=1.03,MEMORY=4;
const timed=/^(?:ms|again|alive|ready|times)$|[a-z]Ms$|^cpu(?:Open|Save|IO)?Ms$/;
const sized=/MiB$/;
function kind(name){
  if(name==="fps")return "fps";
  return sized.test(name)?"MiB":timed.test(name)?"ms":null;
}
function leaves(value,trail,type,visit){
  if(typeof value==="number"){
    const measure=type||kind(trail.at(-1)||"");
    if(measure&&Number.isFinite(value))visit(trail,value,measure);
  }else if(value&&typeof value==="object"){
    for(const [key,next]of Object.entries(value)){
      if(key==="memory"||key==="meta"||key==="settings")continue;
      const array=Array.isArray(value);
      leaves(next,array?trail.concat("#"+key):trail.concat(key),type||(array?null:kind(key)),visit);
    }
  }
}
function collect(files){
  const table=new Map(),failures=[];
  for(const file of files){
    const {samples}=JSON.parse(fs.readFileSync(file,"utf8"));
    if(!Array.isArray(samples))continue;
    for(const sample of samples){
      if(sample.warmup)continue;
      const head=[path.basename(file,".json"),sample.task,sample.type,sample.mode].filter(v=>typeof v==="string").join("/");
      if(sample.error||sample.errors?.length){failures.push([head,sample.name,String(sample.error||sample.errors[0]).slice(0,160)]);continue;}
      const {name,task,type,mode,index,...body}=sample;
      leaves(body,[],null,(trail,value,measure)=>{
        const key=head+" "+trail.filter(t=>t!=="result"&&t!=="output").join(".");
        if(!table.has(key))table.set(key,{measure,electron:[],rust:[]});
        table.get(key)[name]?.push(value);
      });
    }
  }
  return {table,failures};
}
function judge(table){
  const rows=[];
  for(const [key,{measure,electron,rust}]of table){
    if(!electron.length||!rust.length)continue;
    const e=median(electron),r=median(rust);
    const slack=measure==="ms"?CLOCK:measure==="MiB"?MEMORY:0;
    const worse=measure==="fps"?r<e/NOISE:r>e*NOISE&&r-e>slack;
    rows.push({key,measure,electron:e,rust:r,ratio:e?r/e:r?Infinity:1,worse,runs:Math.min(electron.length,rust.length)});
  }
  return rows;
}
module.exports={collect,judge,median};
if(require.main===module){
  const args=process.argv.slice(2),all=args.includes("--all");
  const files=args.filter(a=>!a.startsWith("--")).flatMap(entry=>fs.statSync(entry).isDirectory()?
    fs.readdirSync(entry).filter(f=>f.endsWith(".json")).sort().map(f=>path.join(entry,f)):[entry]);
  const {table,failures}=collect(files),rows=judge(table);
  const show=rows.filter(r=>all||r.worse).sort((a,b)=>b.ratio-a.ratio);
  const fmt=v=>v>=100?v.toFixed(0):v.toFixed(1);
  for(const row of show)console.log([row.worse?"-":"+",row.key,fmt(row.electron)+" → "+fmt(row.rust)+" "+row.measure,"×"+row.ratio.toFixed(2)].join("  "));
  for(const [head,name,text]of failures)console.log("!  "+head+"  "+name+"  "+text);
  const worse=rows.filter(r=>r.worse).length;
  console.log(rows.length+" measures, "+(rows.length-worse)+" at least as good, "+worse+" behind, "+failures.length+" failed runs");
  if(worse||failures.length)process.exitCode=1;
}
