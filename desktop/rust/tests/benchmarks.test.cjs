"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawnSync}=require("node:child_process");
const {collect,judge}=require("../benchmarks/verdict.cjs");
const {runSuite}=require("../benchmarks/suite.cjs");
function dir(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"typer-measure-"));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}
const row=(name,index,result={ms:10})=>({name,index,task:"brush",result});
const pair=[row("electron",0),row("rust",0)];
const evaluate=file=>spawnSync(process.execPath,[path.join(__dirname,"../benchmarks/verdict.cjs"),file],{encoding:"utf8"});
test("Paired comparisons retain the slowest frames and distinguish a tie from a win",t=>{
  const file=path.join(dir(t),"custom.json");
  const samples=[row("electron",0,{p95Ms:17,endP95Ms:4,duration:21,ms:17,fps:90}),
    row("rust",0,{p95Ms:20,endP95Ms:5,duration:13,ms:16,fps:97})];
  fs.writeFileSync(file,JSON.stringify({samples}));
  const {table,failures}=collect([file]);
  assert.deepEqual(failures,[]);
  const values=judge(table),keys=test=>values.filter(test).map(v=>v.key);
  assert.deepEqual(keys(v=>v.worse),["editor/brush p95Ms"]);
  assert.deepEqual(keys(v=>v.better),["editor/brush duration","editor/brush fps"]);
  assert.deepEqual(keys(v=>!v.better&&!v.worse),["editor/brush endP95Ms","editor/brush ms"]);
  assert.equal(evaluate(file).status,1);
});
test("Missing, failed, duplicate and unpaired runs cannot pass",t=>{
  const file=path.join(dir(t),"editor.json");
  for(const payload of [{},{samples:[]},{samples:[pair[0]]},{samples:[pair[0],row("rust",1)]},
    {samples:[...pair,pair[0]]},{samples:[pair[0],row("rust",0,{ms:10,p95Ms:77})]},
    {samples:[...pair,{...row("rust",1),error:"aborted"}]},
    {samples:pair,suite:{status:0,iterations:2,cases:["brush"]}},
    {samples:pair,suite:{status:1,iterations:1,cases:["brush"]}}]){
    fs.writeFileSync(file,JSON.stringify(payload));
    assert.ok(collect([file]).failures.length,JSON.stringify(payload));
  }
  assert.equal(evaluate(file).status,2);
  fs.writeFileSync(file,JSON.stringify({samples:pair}));
  assert.equal(evaluate(file).status,0);
});
test("A targeted suite ignores unrelated old files, even when a child dies before writing",t=>{
  const out=dir(t),seen=[];
  fs.writeFileSync(path.join(out,"launch.json"),JSON.stringify({samples:pair}));
  fs.writeFileSync(path.join(out,"stale.json"),"old run");
  const run=(_,args)=>{
    const [script,iterations,file,task]=args;
    seen.push([path.basename(script),iterations,task]);
    if(script.endsWith("launch.cjs"))return {status:null,signal:"SIGTERM"};
    if(script.endsWith("editor.cjs")){
      fs.writeFileSync(file,JSON.stringify({samples:pair}));
      return {status:0};
    }
    assert.deepEqual(args.slice(1),[path.join(out,"brush.json")]);
    assert.deepEqual(collect(args.slice(1)).failures,[]);
    return {status:0};
  };
  assert.equal(runSuite(["1",out,"launch","brush"],run),2);
  assert.deepEqual(seen.slice(0,2),[["launch.cjs","3",undefined],["editor.cjs","1","brush"]]);
  assert.equal(seen.length,3);
  assert.throws(()=>runSuite(["0",out,"brush"],run),/positive/);
  assert.throws(()=>runSuite(["1",out,"..\/editor"],run),/Unknown/);
});

test("Timings with legacy names and over-budget frames survive without counting image metadata",t=>{
  const file=path.join(dir(t),"editor.json");
  const tasks={
    script:{first:3,next:4,editing:5},frames:{scale:10,unwrap:4,point:5},edits:{editing:6,replacing:8},
    screen:{flat:7,gradient:9},levels:{rgb:{open:1,each:2,commit:3,total:4},grayscale:5},
    paper:{ms:16,flat:81},bubbles:{tail:{p95:9,px:88}},paint:{burn:{p95:11}},
    brush:{ms:20,frames:400,over25ms:0},drag:{layer:{ms:6,slow:2}}
  };
  const samples=[];
  for(const [task,result]of Object.entries(tasks))for(const name of ["electron","rust"]){
    samples.push({name,task,index:0,result,peakMiB:250,cpuMs:130});
  }
  samples.find(s=>s.task==="brush"&&s.name==="rust").result={...tasks.brush,over25ms:1};
  const suite={status:0,iterations:1,cases:Object.keys(tasks)};
  fs.writeFileSync(file,JSON.stringify({samples,suite}));
  const {table,failures}=collect([file]);
  assert.deepEqual(failures,[]);
  for(const key of ["frames unwrap","script first","script next","screen flat","levels rgb.commit",
    "levels grayscale","paint burn.p95","bubbles tail.p95","edits replacing"]){
    assert.equal(table.get("editor/"+key)?.measure,"ms",key);
  }
  assert.equal(table.get("editor/drag layer.slow").measure,"frames");
  for(const key of ["paper flat","brush frames","bubbles tail.px"])assert.ok(!table.has("editor/"+key));
  assert.deepEqual(judge(table).filter(v=>v.worse).map(v=>v.key),["editor/brush over25ms"]);
  const result=evaluate(file);
  assert.equal(result.status,1);
  assert.doesNotMatch(result.stdout,/Infinity/);
});
test("A missing measurement on both sides or a malformed suite cannot give a green report",t=>{
  const file=path.join(dir(t),"editor.json"),suite={status:0,iterations:1,cases:["brush"]};
  const extra=name=>row(name,1,{ms:12,p95Ms:17});
  for(const report of [
    {samples:[...pair,extra("electron"),extra("rust")],suite:{...suite,iterations:2}},
    {samples:pair.map(s=>({...s,peakMiB:250,cpuMs:120,result:{strokes:16}})),suite},
    {samples:pair,suite:{...suite,iterations:0}},
    {samples:pair,suite:{...suite,cases:null}},
    {samples:pair,suite:{...suite,cases:["brush","brush"]}},
    {samples:pair,suite:null},
    {samples:pair,suite:{...suite,iterations:Number.MAX_SAFE_INTEGER}},
    {samples:[...pair,extra("electron"),extra("rust")],suite}
  ]){
    fs.writeFileSync(file,JSON.stringify(report));
    assert.ok(collect([file]).failures.length,JSON.stringify(report));
  }
  fs.writeFileSync(file,'{"samples":');
  assert.equal(evaluate(file).status,2);
});
test("The verdict separates system-specific memory counters",t=>{
  const folder=dir(t),suite={status:0,iterations:1,cases:[""]};
  const files=["one","two"].map(b=>path.join(folder,b+".json"));
  const samples=["electron","rust"].map(name=>({name,index:0,ms:12,peakMiB:213}));
  const write=(file,settings)=>fs.writeFileSync(file,JSON.stringify({samples,suite:settings}));
  for(const file of files)write(file,suite);
  assert.deepEqual(collect(files).failures,[]);
  const linux={...suite,memory:"cgroup-v2-anon+shmem"};
  write(files[0],linux);
  assert.match(JSON.stringify(collect(files).failures),/Incompatible memory counters/);
  write(files[1],linux);
  assert.deepEqual(collect(files).failures,[]);
});

test("Mac memory reports reject lost processes instead of returning a zero peak",
  {skip:process.platform!=="darwin"},async()=>{
    const {monitor}=require("../benchmarks/common.cjs");
    const valid=await monitor([process.pid]);
    const reading=await valid();
    assert.ok(reading.peak>0&&reading.count>0);
    assert.deepEqual(await valid(),reading);
    const child=require("node:child_process").spawn(process.execPath,["-e","setTimeout(()=>{},10000)"]);
    try{
      const closed=require("node:events").once(child,"close");
      const partial=await monitor([process.pid,child.pid]);
      child.kill();
      await closed;
      await assert.rejects(partial(),/Incomplete memory samples/);
    }finally{if(child.exitCode===null&&child.signalCode===null)child.kill();}
    const failed=await monitor([process.pid,2147483647]);
    await assert.rejects(failed(),/Incomplete memory samples/);
    await assert.rejects(failed(),/Incomplete memory samples/);
  });

test("A failed memory poll still closes the app and removes its private profile",async()=>{
  const {finish}=require("../benchmarks/common.cjs");
  const calls=[];
  const profile={remove(){calls.push("remove");}};
  const app={async close(){calls.push("close");}};
  const stop=async()=>{calls.push("stop");throw Error("Lost process");};
  await assert.rejects(finish(profile,app,stop),/Lost process/);
  assert.deepEqual(calls,["stop","close","remove"]);
  calls.length=0;
  await assert.rejects(finish(profile,{async close(){throw Error("Close failed");}}),/Close failed/);
  assert.deepEqual(calls,["remove"]);
});

test("Reopening a results folder cannot count old, partial or interrupted runs",t=>{
  const folder=dir(t);
  const old=path.join(folder,"launch.json"),fresh=path.join(folder,"brush.json");
  fs.writeFileSync(old,JSON.stringify({samples:pair}));
  const run=(_,args)=>{
    const [script,,file]=args;
    if(script.endsWith("launch.cjs"))return {status:null,signal:"SIGTERM"};
    if(script.endsWith("editor.cjs"))fs.writeFileSync(file,JSON.stringify({samples:pair}));
    return {status:0};
  };
  assert.equal(runSuite(["1",folder,"launch","brush"],run),2);
  assert.deepEqual(JSON.parse(fs.readFileSync(old)).samples,pair);
  const failed=evaluate(folder);
  assert.equal(failed.status,2,failed.stdout);
  assert.match(failed.stdout,/launch.*different run/);
  const previous=fs.readFileSync(fresh);
  assert.equal(runSuite(["1",folder,"brush"],run),0);
  const ready=evaluate(folder);
  assert.equal(ready.status,0,ready.stdout);
  assert.match(ready.stdout,/1 measures, 0 ahead, 1 within tolerance, 0 behind, 0 errors/);
  const index=path.join(folder,"suite.index");
  const plan=fs.readFileSync(index);
  fs.unlinkSync(index);
  assert.match(evaluate(folder).stdout,/Missing suite index/);
  assert.equal(evaluate(fresh).status,0);
  fs.writeFileSync(index,plan);
  fs.writeFileSync(fresh,previous);
  assert.equal(evaluate(folder).status,2);
  fs.unlinkSync(fresh);
  assert.equal(evaluate(folder).status,2);
  fs.writeFileSync(path.join(folder,"suite.index"),"{");
  assert.equal(evaluate(folder).status,2);
  fs.writeFileSync(path.join(folder,"suite.index"),JSON.stringify({run:"x",jobs:["../escape"]}));
  assert.match(evaluate(folder).stdout,/Invalid suite index/);
});

test("Individual and legacy reports stay readable without a suite index",t=>{
  const folder=dir(t);
  const file=path.join(folder,"brush.json");
  fs.writeFileSync(file,JSON.stringify({samples:pair}));
  assert.equal(evaluate(folder).status,0);
  assert.equal(evaluate(file).status,0);
});

test("The portable chart uses the verdict, separates sizes and includes all samples",t=>{
  const {write}=require("../benchmarks/report.cjs");
  const folder=dir(t),file=path.join(folder,"editor.json"),html=path.join(folder,"report.html");
  const samples=["electron","rust"].flatMap((name,i)=>[0,1,2].map(index=>({
    ...row(name,index,{ms:12-6*i+index,hash:"test-only-fingerprint"}),
    baselineMiB:200-i*50,peakMiB:250+i*25,cpuMs:25
  })));
  fs.writeFileSync(file,JSON.stringify({samples,suite:{iterations:3,cases:["brush"],status:0}}));
  const source="TypeR </script><script>window.injected=true</script> $&";
  const opts={source,packages:[["installed",2**22,2**21]]};
  const stats=write(folder,html,opts);
  assert.deepEqual(stats.errors,[]);
  assert.deepEqual(stats.counts,[1,0,1]);
  assert.deepEqual(stats.withBaselines,[2,0,1]);
  assert.equal(stats.total,2);
  assert.equal(stats.baselines,1);
  assert.equal(stats.rows.find(s=>s.key==="package installed").r,2);
  assert.equal(stats.rows.find(s=>s.key==="editor/brush cpuMs").step,true);
  const time=stats.rows.find(s=>s.key==="editor/brush ms");
  assert.deepEqual([time.es,time.rs,time.e,time.r],[[12,13,14],[6,7,8],13,7]);
  const output=fs.readFileSync(html,"utf8");
  assert.equal(output.includes("test-only-fingerprint"),false);
  assert.equal(output.split("</script>").length,2);
  const script=output.match(/<script>([\s\S]+?)<\/script>/)[1];
  assert.doesNotThrow(()=>new Function(script));
  assert.equal(JSON.parse(script.match(/const report=(.+);/)[1]).source,source);
  assert.throws(()=>write(folder,file,opts),/HTML/);
  assert.throws(()=>write(folder,html,{packages:[["zip",0,1]]}),/size/);
  samples.pop();
  fs.writeFileSync(file,JSON.stringify({samples}));
  const incomplete=write(folder,html);
  assert.ok(incomplete.errors.length);
});

for(const job of ["panel","reading"])test("The "+job+" run plan requires both apps in all three containers",t=>{
  const folder=dir(t);
  const simulate=skip=>runSuite(["1",folder,job],(exe,args)=>{
    const [script,count,file]=args;
    if(path.basename(script)==="verdict.cjs")return {status:evaluate(folder).status};
    assert.equal(path.basename(script),job+".cjs");
    assert.equal(count,"1");
    const samples=["folder","zip","rar"].filter(type=>type!==skip)
      .flatMap(type=>["electron","rust"].map(name=>({name,index:0,type,scanMs:7,openMs:11,totalMs:22})));
    fs.writeFileSync(file,JSON.stringify({samples}));
    return {status:0};
  });
  assert.equal(simulate(),0);
  assert.equal(collect([folder]).table.size,9);
  assert.equal(simulate("rar"),2);
  assert.deepEqual(collect([folder]).failures,[[job,"both","Expected 6 runs, got 4"]]);
});
test("A fast but different image is excluded even when another check has already failed",t=>{
  const folder=dir(t),file=path.join(folder,"editor.json");
  const samples=[];
  for(const name of ["electron","rust"]){
    const baseline=name==="electron",ms=baseline?30:1;
    const add=(task,fields)=>samples.push({name,task,index:0,result:{ms,...fields}});
    add("columns",{glyphs:4,coverage:130000,length:baseline?20:21});
    add("bubbles",{hash:baseline?"ef":"ab"});
    add("captions",{hash:name,edited:name+"-edit"});
  }
  fs.writeFileSync(file,JSON.stringify({checks:"editor-v1",samples}));
  const {table,failures}=collect([file]);
  assert.deepEqual(failures.map(([head])=>head).sort(),["editor/bubbles","editor/columns"]);
  assert.match(JSON.stringify(failures),/Vertical text changed/);
  assert.match(JSON.stringify(failures),/Fingerprint mismatch in bubbles/);
  assert.deepEqual([...table.keys()],["editor/captions ms"]);
  const verdict=evaluate(file);
  assert.equal(verdict.status,2);
  assert.match(verdict.stdout,/1 measures, 1 ahead, 0 within tolerance, 0 behind, 2 errors/);
  const summary=require("../benchmarks/report.cjs").data(folder);
  assert.equal(summary.total,1);
  assert.equal(summary.errors.length,2);
  // A stale status on a legacy report cannot hide an unknown validator.
  fs.writeFileSync(file,JSON.stringify({checks:"editor-v2",samples}));
  const newer=collect([file]);
  assert.equal(newer.table.size,0);
  assert.match(JSON.stringify(newer.failures),/Unknown checks/);
});
test("A drag and a transform still have to produce the same image",t=>{
  const file=path.join(dir(t),"editor.json");
  const samples=[];
  for(const task of ["transform","drag"])for(const name of ["electron","rust"]){
    const turn={ms:5,box:[0,0,20,10],ink:1250,hash:task};
    samples.push({task,name,index:0,result:{quarterTurn:turn}});
  }
  fs.writeFileSync(file,JSON.stringify({checks:"editor-v1",samples}));
  const {table,failures}=collect([file]);
  assert.match(JSON.stringify(failures),/Free Transform changed/);
  assert.equal(table.size,0);
  for(const sample of samples)sample.result.quarterTurn.hash="ok";
  fs.writeFileSync(file,JSON.stringify({checks:"editor-v1",samples}));
  assert.deepEqual(collect([file]).failures,[]);
  assert.equal(collect([file]).table.size,2);
});
