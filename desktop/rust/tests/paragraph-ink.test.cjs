"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {workspace,launch}=require("./driver.cjs");
const {render,tasks}=require("./print-fixture.cjs");
test("Long dialogues and mixed font masks work in the desktop renderer",{skip:process.platform==="win32"},async t=>{
  const a=workspace(),app=await launch(a);
  t.after(async()=>{try{await app.close();}finally{a.remove();}});
  const wanted=tasks.filter(v=>!v.alt&&v.name==="WildjessNormal"&&v.lines>6||
    v.alt&&v.name==="WildjessNormal"&&["WildjessItalic","Bangers-Regular"].includes(v.alt));
  const measured=new Map();
  for(const sample of wanted){
    await t.test([sample.name,sample.alt||"",sample.colour?"colour":"black",sample.lines].join(" "),async()=>{
      const v=await app.evaluate(render,sample);
      assert.ok(v.used>0&&v.used===v.calls);
      assert.ok(v.mass>8000*sample.lines);
      if(!sample.alt)return;
      const key=sample.alt+"/"+sample.lines;
      if(!sample.colour){measured.set(key,v);return;}
      const black=measured.get(key);
      assert.deepEqual(v.dims,black.dims);
      assert.deepEqual(v.anchor,black.anchor);
      assert.ok(v.mass<black.mass*.98&&v.mass>black.mass*.7);
    });
  }
  assert.deepEqual(app.problems,[]);
});
