"use strict";
// List every measure where Rust does not beat Electron.
// node benchmarks/verdict.cjs reports/suite [--all]
// Accepts report files and folders. The exit code is 1 while one measure
// remains slower or heavier than the reference, 2 for incomplete data.
const fs=require("node:fs"),path=require("node:path");
const median=list=>{
  const rows=[...list].sort((a,b)=>a-b),mid=rows.length>>1;
  return rows.length%2?rows[mid]:(rows[mid-1]+rows[mid])/2;
};
// WebKit rounds performance.now() to 1 ms. A measure cannot be told apart
// from the reference below that step, nor below 3% between two medians.
const CLOCK=1,NOISE=1.03,MEMORY=4;
const timed=/^(?:ms|again|alive|ready|times|duration)$|[a-zA-Z0-9]Ms$/;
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
// Steps of a longer operation. The user waits for the whole of it, listed
// second. A step is only a problem while the whole is not ahead.
const STEPS=[
  [/^editor\/channels (rgb|gray)\.(prepare|worker)Ms$/,"$1.ms"],
  [/^editor\/contours (layout|paint|recolor)Ms$/,"ms"],
  [/^editor\/columns (fonts|layout|render|update)Ms$/,"ms"],
  [/^editor\/packets (save|read)Ms$/,"ms"],
  [/^editor\/hyphen (load)?Ms$/i,"totalMs"],
  [/^editor\/(scale|transform|drag) (\w+)\.submitMs$/,"$2.ms"],
  [/^editor\/drag (\w+)\.(box|paint|drag)Ms$/,"$1.ms"],
  [/^editor\/resizeFile (submit|resize|open)Ms$/,"ms"],
  [/^editor\/imported (\w+)\.(decode|paint)Ms$/,"$1.ms"],
  [/^editor\/export (\w+)\.encodeMs$/,"$1.ms"],
  [/^pictures (.+)\.(ms|fetchMs)$/,"$1.displayMs"]
];
// What a task adds to the memory of the idle application, and the processor
// time of the page's process with the preparation of the test in it.
const INDICATIVE=/ deltaMiB$|^editor\/\w+ cpuMs$/;
function collect(files){
  const table=new Map(),failures=[];
  if(!files.length)failures.push(["suite","both","No reports"]);
  for(const file of files){
    const basename=path.basename(file,".json");
    const {samples,suite}=JSON.parse(fs.readFileSync(file,"utf8"));
    if(suite&&suite.status!==0)failures.push([basename,"both","Benchmark process failed"]);
    if(!Array.isArray(samples)||!samples.some(s=>s&&!s.warmup&&s.name!=="system")){
      failures.push([basename,"both","No measurements"]);
      continue;
    }
    const pairs=new Map(),seen=new Set();
    for(const sample of samples){
      if(sample?.warmup)continue;
      const {name,task,type,mode,index,error,errors,...body}=sample||{};
      const head=[task?"editor":basename,task,type,mode].filter(v=>typeof v==="string").join("/");
      if(error||errors?.length)failures.push([head,name,String(error||errors[0]).slice(0,160)]);
      if(name==="system"&&basename==="cadence")continue;
      if(!["electron","rust"].includes(name)||!Number.isSafeInteger(index)||index<0){
        failures.push([head,name,"Invalid runtime or run index"]);
        continue;
      }
      const id=head+" #"+index;
      if(!pairs.has(id))pairs.set(id,{index});
      const pair=pairs.get(id);
      if(pair[name]){
        failures.push([id,name,"Duplicate sample"]);
        continue;
      }
      const metrics=pair[name]=new Map();
      seen.add(JSON.stringify([name,index,task||type||""]));
      if(error||errors?.length)continue;
      leaves(body,[],null,(trail,value,measure)=>{
        const key=head+" "+trail.filter(t=>t!=="result"&&t!=="output").join(".");
        metrics.set(key,{value,measure});
      });
      if(!metrics.size)failures.push([id,name,"No numeric measurements"]);
    }
    if(suite){
      for(const scenario of suite.cases)for(let i=0;i<suite.iterations;i++)for(const runtime of ["electron","rust"]){
        if(!seen.has(JSON.stringify([runtime,i,scenario])))
          failures.push([basename+(scenario?"/"+scenario:"")+" #"+i,runtime,"Missing run"]);
      }
    }
    for(const [id,pair]of pairs){
      const {electron,rust}=pair;
      if(!electron||!rust){
        failures.push([id,electron?"rust":"electron","Missing paired sample"]);
        continue;
      }
      if(!electron.size||!rust.size)continue;
      for(const key of new Set([...electron.keys(),...rust.keys()])){
        const e=electron.get(key),r=rust.get(key);
        if(!e||!r){
          failures.push([key+" #"+pair.index,e?"rust":"electron","Missing measurement"]);
          continue;
        }
        if(!table.has(key))table.set(key,{measure:e.measure,electron:[],rust:[]});
        const entry=table.get(key);
        entry.electron.push(e.value);
        entry.rust.push(r.value);
      }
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
    const better=measure==="fps"?e<r/NOISE:e>r*NOISE&&e-r>slack;
    rows.push({key,measure,electron:e,rust:r,ratio:e?r/e:r?Infinity:1,worse,better,indicative:INDICATIVE.test(key),
      runs:Math.min(electron.length,rust.length)});
  }
  const byKey=new Map(rows.map(row=>[row.key,row]));
  for(const row of rows)for(const [step,whole]of STEPS){
    const found=row.key.match(step);
    if(!found)continue;
    const total=byKey.get(row.key.slice(0,row.key.indexOf(" ")+1)+whole.replace(/\$(\d)/g,(_,i)=>found[i]));
    if(total&&!total.worse)row.indicative=true;
  }
  return rows;
}
module.exports={collect,judge,median};
if(require.main===module){
  const args=process.argv.slice(2),all=args.includes("--all");
  const files=args.filter(a=>!a.startsWith("--")).flatMap(entry=>fs.statSync(entry).isDirectory()?
    fs.readdirSync(entry).filter(f=>f.endsWith(".json")).sort().map(f=>path.join(entry,f)):[entry]);
  const {table,failures}=collect(files),rows=judge(table);
  const show=rows.filter(r=>all||r.worse).sort((a,b)=>a.indicative-b.indicative||b.ratio-a.ratio);
  const fmt=v=>v===0?"0":v<.1?v.toPrecision(2):v.toFixed(v>=100?0:v<1?2:1);
  for(const row of show)console.log([row.better?"+":!row.worse?"=":row.indicative?"~":"-",row.key,fmt(row.electron)+" → "+fmt(row.rust)+" "+row.measure,"×"+row.ratio.toFixed(2)].join("  "));
  for(const [head,name,text]of failures)console.log("!  "+head+"  "+name+"  "+text);
  const main=rows.filter(r=>!r.indicative),worse=main.filter(r=>r.worse).length,better=main.filter(r=>r.better).length;
  console.log(main.length+" measures, "+better+" ahead, "+(main.length-worse-better)+" within tolerance, "+worse+" behind, "+failures.length+" errors");
  console.log("~ steps of an operation that is ahead as a whole, and indicative totals");
  if(failures.length)process.exitCode=2;
  else if(worse)process.exitCode=1;
}
