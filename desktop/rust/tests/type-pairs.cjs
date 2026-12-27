"use strict";
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const assert=require("node:assert/strict");

async function pairs(measure,options){
  async function run(target){
    const work=workspace();
    let app;
    try{
      app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target,work.profile);
      const data=await app.evaluate(measure,options,90000);
      assert.deepEqual(app.problems,[]);
      return data;
    }finally{
      if(app)await app.close();work.remove();
    }
  }
  const reference=await run("electron"),actual=await run("rust");
  assert.deepEqual(reference.map(line=>line.pos),actual.map(line=>line.pos));
  const stats={count:0,width:0,ink:0};
  for(const [i,row] of reference.entries()){
    const native=actual[i];
    assert.equal(native.metrics.length,row.metrics.length);
    for(const [j,m]of row.metrics.entries()){
      const delta=m.map((v,k)=>Math.abs(v-native.metrics[j][k]));
      assert.ok(delta.every(Number.isFinite));
      const [,,...edges]=delta;
      if(delta[1]>stats.width){
        stats.width=delta[1];
        stats.where=[...row.pos,j];
      }
      // Canvas can place the zero-area box of a spaces-only string
      // at either end of a word. Width still governs its caret stops.
      if(m[4]||m[5]||native.metrics[j][4]||native.metrics[j][5])stats.ink=Math.max(...edges,stats.ink);
      stats.count++;
    }
  }
  return stats;
}
module.exports={pairs};
