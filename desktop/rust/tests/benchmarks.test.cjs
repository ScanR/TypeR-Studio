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
