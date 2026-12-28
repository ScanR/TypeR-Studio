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
