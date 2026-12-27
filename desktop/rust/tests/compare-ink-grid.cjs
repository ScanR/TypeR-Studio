"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict");
const measure=require("./ink-grid.cjs");
const path=require("node:path");
async function run(electron){
  const work=workspace();let app;
  try{
    const options=electron?{exe:path.resolve(electron),env:{TYPER_TEST:"1"},args:process.argv.slice(3)}:{};
    app=await launch({...work,...options});
    const result=[];
    for(const style of [{},{fontCaps:"smallCaps"},{syntheticItalic:true}])result.push(...await app.evaluate(measure,style));
    assert.deepEqual(app.problems,[]);
    return result;
  }finally{await app?.close();work.remove();}
}
(async()=>{
  assert.equal(process.platform,"linux");
  assert.ok(process.argv[2],"Pass the path to the instrumented Linux Electron binary");
  const baseline=await run(process.argv[2]),rows=await run();
  assert.equal(rows.length,768);
  const errors=[[],[],[],[],[]];
  for(const [i,row] of rows.entries()){
    const expected=baseline[i];
    assert.deepEqual(expected.pos,row.pos);
    for(const [j,test] of row.metrics.entries()){
      const ref=expected.metrics[j];
      assert.equal(test[0],ref[0]);
      for(let k=1;k<=5;k++)errors[k-1].push(Math.abs(test[k]-ref[k]));
    }
  }
  for(const [i,key] of ["width","left","right","ascent","descent"].entries()){
    const series=errors[i].sort((a,b)=>a-b);
    console.log(key,series.length,"p95",series[Math.floor(.95*series.length)],"max",series.at(-1));
    assert.equal(series.length,12288);
    assert.ok(series.at(-1)<.0011);
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
