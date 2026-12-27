"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const benchmark=require("../benchmarks/packets.cjs");
test("PSD XMP packets preserve other namespaces, whitespace and TypeR properties",async t=>{
  const work=workspace();let page;
  try{
    page=await launch(work);
    const check=await page.evaluate(benchmark,{check:true},90000);
    t.diagnostic(JSON.stringify(check));
    assert.equal(check.n,640);
    assert.ok(check.foreign>150);
    assert.ok(check.bytes>1700000);
    const large=await page.evaluate(benchmark,null);
    assert.equal(large.total,28803);
    assert.equal(large.bytes,3433611);
    assert.equal(large.hash,"af9acdfe1b306fffdd8197493a92090e3ebab1e831d83893769f5563729748fb");
    assert.deepEqual(page.problems,[]);
  }finally{await page?.close();work.remove();}
});
