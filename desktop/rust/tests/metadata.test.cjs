"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const benchmark=require("../benchmarks/metadata.cjs");

test("PSD settings survive reordered layers, duplicates and edited SFX folders",async t=>{
  const work=workspace();let page;
  try{
    page=await launch(work);
    const check=await page.evaluate(benchmark,{check:true},90000);
    t.diagnostic(JSON.stringify(check));
    assert.equal(check.pages,320);
    assert.equal(check.properties,66398);
    assert.equal(check.matched,58688);
    assert.equal(check.hash,3838405677);
    for(const key of ["letters","strokes","warps","offsurface","across","sfx"])assert.ok(check.counts[key]>1200);
    const fixed=await page.evaluate(benchmark,null);
    assert.equal(fixed.pages,5);
    assert.equal(fixed.matched,17890);
    assert.equal(fixed.hash,617903924);
    assert.deepEqual(page.problems,[]);
  }finally{await page?.close();work.remove();}
});
