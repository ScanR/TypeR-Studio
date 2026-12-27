"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const stroke=require("./mask-stroke.cjs");
test("Quick Mask and layer masks repaint a stroke exactly",async t=>{
  const w=workspace(),app=await launch(w);
  t.after(async()=>{try{await app.close();}finally{w.remove();}});
  assert.ok(await app.evaluate(()=>TypeRDesktop.rasterReady));
  const large=process.env.TYPER_LARGE_TESTS==="1";
  for(const s of stroke.cases){
    if(!large&&!(s.gray===0||s.gray===200))continue;
    await t.test(JSON.stringify(s),async()=>{
      const a=await app.evaluate(stroke,s);
      const b=await app.evaluate(stroke,{...s,history:true,step:11,restore:true});
      assert.ok(b.handled&&b.redo&&b.replay&&b.exit);
      assert.equal(a.image===b.image,true,"Mask depends on preview rate");
      assert.ok(b.path.length>0);
    });
  }
  for(const target of ["mask","quick"]){
    for(const hardness of [100,47]){
      await t.test("many overlapping strokes, "+target+" at "+hardness+"%",async()=>{
        const s={target,hardness,history:true,gray:25,size:16.5,opacity:.38,step:23,clip:true,shade:true,repeat:large?43:6,origin:-18,restore:true};
        const b=await app.evaluate(stroke,s,60000);
        const a=await app.evaluate(stroke,{...s,step:0,restore:false,history:false},60000);
        assert.ok(b.handled&&b.redo&&b.replay&&b.exit);
        assert.equal(a.image===b.image,true,"Strokes depend on preview rate");
      });
    }
  }
  assert.deepEqual(app.problems,[]);
});
