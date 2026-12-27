"use strict";
// Compare the visible pixels at the same alpha. Reading straight RGB over
// a nearly transparent pixel magnifies a one-step premultiplied difference.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const {resizeSample,samples,afterResize}=require("./scale-fixture.cjs");
// GPU and software Skia do not pick the same resampler. A capture from
// the accelerated reference host lets another platform exercise the same
// baseline, including in an Xvfb session without a hardware renderer.
const fs=require("node:fs"),z=require("node:zlib");
const [, ,flag,file]=process.argv;
if(flag&&(!["--record","--compare"].includes(flag)||!file))throw Error("Use --record <path> or --compare <path>");
const capture=flag==="--compare"?JSON.parse(z.gunzipSync(fs.readFileSync(file))):null;
if(capture)assert.deepEqual(capture.samples,samples,"The reference was recorded with different samples");
function compare(actual,expected){
  const a=Buffer.from(actual,"base64"),b=Buffer.from(expected,"base64");
  assert.equal(a.length,b.length);
  const channel=(p,i)=>i%4===3?p[i]:Math.round(p[i]*p[(i&~3)+3]/255);
  let different=0,maximum=0,total=0;
  for(let i=0;i<a.length;i++){
    const d=Math.abs(channel(a,i)-channel(b,i));
    different+=+(d!==0);maximum=Math.max(d,maximum);total+=d;
  }
  return {different,maximum,total,length:a.length};
}
(async()=>{
  const results=[],baseline=capture?.baseline||[];
  let composited=capture?.composited;
  for(const name of capture?["rust"]:["electron","rust"]){
    const work=workspace();let page;
    try{
      page=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(name,work.profile);
      for(const [i,spec]of samples.entries()){
        const {image,applied,...bounds}=await page.evaluate(resizeSample,spec,60000);
        if(name==="electron"){baseline.push({image,bounds});continue;}
        assert.equal(applied,true,JSON.stringify(spec));
        assert.deepEqual(bounds,baseline[i].bounds);
        const row=compare(image,baseline[i].image);
        const exact=spec.large?spec.x*2===spec.w&&spec.y*2===spec.h:!spec.offset&&!(spec.x>spec.w&&spec.y>spec.h);
        const limit=exact?0:spec.large?2:1;
        const passed=row.maximum<=limit&&(!spec.large||row.total/row.length<0.03);
        results.push({...row,spec,passed});
        if(!passed)console.error(JSON.stringify({spec,...row}));
      }
      const actual=await page.evaluate(afterResize,null,60000);
      if(name==="electron")composited=actual;
      else assert.deepEqual(actual,composited);
      assert.deepEqual(page.problems,[]);
    }finally{if(page)await page.close();work.remove();}
  }
  if(flag==="--record")fs.writeFileSync(file,z.gzipSync(JSON.stringify({samples,baseline,composited}),{level:1}),{flag:"wx"});
  console.log(composited.length*2,"resized composites, all hashes identical");
  const total=name=>results.reduce((a,b)=>a+b[name],0);
  console.log(results.length,"resizes",total("length"),"channels",total("different"),"different, peak",
    Math.max(...results.map(r=>r.maximum)),"mean",total("total")/total("length"));
  assert.ok(results.every(row=>row.passed));
})().catch(err=>{console.error(err);process.exitCode=1;});
