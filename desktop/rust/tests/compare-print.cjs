"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const {render,tasks}=require("./print-fixture.cjs");
const {compare}=require("./glyph-fixture.cjs");
async function read(target){
 const a=workspace(),app=target==="el"?await start("electron",a.profile):process.env.TYPER_BENCH_RELEASE?await start("rust",a.profile):await launch(a);try{
 const out=[];
 for(const test of tasks)out.push(await app.evaluate(render,test));
 assert.deepEqual(app.problems,[]);return out;
 }finally{await app.close();a.remove()}
}
(async()=>{
 const baseline=await read("el"),rust=await read("rust");
 const out=[];
 for(const [i,t] of tasks.entries()){
   const ref=baseline[i],v=rust[i];
   if(!ref){assert.ok(!v);continue;}
   const q=compare(ref,v);
   out.push({t,...q});
   assert.ok(v.used&&v.calls===v.used&&q.pixels>100&&q.mean<=2&&Math.abs(q.ink)<=1&&q.box<=1,JSON.stringify({t,q}));
   assert.ok(q.position<.001,JSON.stringify({t,q}));
 }
 assert.ok(out.length>=30);
 if(process.env.TYPER_TEXT_REPORT)fs.writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify(out,null,2));
 const worst=k=>Math.max(...out.map(v=>Math.abs(v[k])));
 console.log("Paragraphs",out.length,"Maximum deviations",{edge:worst("box"),ink:worst("ink"),mean:worst("mean"),anchor:worst("position")});
})().catch(err=>{console.error(err);process.exitCode=1;});
