"use strict";
// Compare the final colour image against both the packaged Electron
// build and its CPU canvas path. Include the same 96 layers in each run.
const assert=require("node:assert/strict");
const path=require("node:path");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const paint=require("../benchmarks/contours.cjs");
async function run(target){
  const work=workspace();let app;
  try{
    app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target==="cpu"?"electron":target,work.profile);
    const result=await app.evaluate(paint,{cpu:target==="cpu",compare:true},90000);
    assert.deepEqual(app.problems,[]);
    const image=PNG.sync.read(Buffer.from(result.image.split(",")[1],"base64"));
    assert.deepEqual([image.width,image.height],[1440,1600]);
    assert.equal(result.count,96);
    return {image,length:result.length,ink:result.ink,pixels:result.samples};
  }finally{if(app)await app.close();work.remove();}
}
function compare(a,b){
  let pixels=0,abs=0,max=0,far=0;
  const left=a.image.data,right=b.image.data;
  const distribution=new Uint32Array(256);
  for(let i=0;i<left.length;i+=4){
    let delta=0;
    for(let k=i;k<i+3;k++){
      const d=Math.abs(right[k]-left[k]);
      abs+=d;delta=Math.max(delta,d);
    }
    if(!delta&&left[i]===255&&left[i+1]===255&&left[i+2]===255)continue;
    distribution[delta]++;
    max=Math.max(max,delta);
    if(delta>32)far++;
    pixels++;
  }
  let n=0,p95=0;
  for(let v=0;v<=255;v++){
    n+=distribution[v];
    if(n>=pixels*.95){p95=v;break;}
  }
  return {pixels,mean:abs/(3*pixels),max,p95,far,ink:100*(b.ink/a.ink-1),advance:Math.abs(a.length-b.length)};
}
(async()=>{
  const installed=await run("electron"),cpu=await run("cpu"),rust=await run("rust");
  const results={electron:compare(installed,rust),cpu:compare(cpu,rust),spread:compare(installed,cpu)};
  console.log(JSON.stringify(results));
  // Chromium uses different filters on a supersampled GPU and a
  // CPU canvas. Compare both, including the sum of the covered ink.
  for(const sample of [results.electron,results.cpu]){
    assert.ok(sample.advance<.03&&Math.abs(sample.ink)<1);
    assert.ok(sample.pixels>200000);
  }
  assert.ok(results.cpu.mean<5&&results.cpu.p95<=32);
  assert.ok(results.electron.mean<results.spread.mean+5);
})().catch(err=>{console.error(err);process.exitCode=1;});
