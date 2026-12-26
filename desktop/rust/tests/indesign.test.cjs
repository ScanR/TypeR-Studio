"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("InDesign vertical, style and story round trip at 72 and 300 ppi",async t=>{
  const work=workspace(),app=await launch({...work,options:{lang:"en",w:1400,h:900}});
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const suite=fs.readFileSync(path.resolve(__dirname,"../../../scripts/test-indesign-vertical.js"),"utf8");
  const scenario=suite.match(/const inPage = (async \(\) => \{[\s\S]*?\n\});/);
  assert.ok(scenario,"InDesign test entry");
  const log=await app.evaluate("("+scenario[1]+")()");
  const failures=log.filter(line=>line.startsWith("FAIL"));
  t.diagnostic(log.length+" checks");
  assert.ok(log.length>20);
  assert.deepEqual(failures,[]);
  assert.deepEqual(app.problems,[]);
});
