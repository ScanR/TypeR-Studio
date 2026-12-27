"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {exercise}=require("./psd-type.cjs");

test("PSD text resource preserves unknown fields, character styles and model indices",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const options of [
    {count:40,cases:12},
    {seed:2031,count:19,cases:3,size:200},
    ...(process.env.TYPER_LARGE_TESTS?[{seed:304,count:310,cases:10},{count:4,size:20000,cases:0}]:[])
  ])await t.test(JSON.stringify(options),async t=>{
    const {count,cases,bytes,indices}=await app.evaluate(exercise,options,120000);
    assert.ok(bytes[1]>bytes[0]);
    assert.equal(indices.length,count+Math.floor(count/2));
    assert.deepEqual(indices.slice(0,Math.floor(count/2)),Array.from({length:Math.floor(count/2)},(_,i)=>i));
    t.diagnostic(JSON.stringify({bytes,count,cases}));
  });
  assert.deepEqual(app.problems,[]);
});
