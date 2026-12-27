"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {render}=require("./glyph-fixture.cjs");
test("Reacquire all fallback faces if a font changes after layout",{skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    await TypeRDesktop.glyphReady;
    await TypeRFonts.ready(["GeezaPro","Thonburi","ArialHebrew","LucidaGrande","PingFangSC-Regular"]);
  });
  const samples=[
    [["Geeza Pro","GeezaPro","Regular"],"نلتقي مرة أخرى!\rأين نحن؟"],
    [["Geeza Pro","GeezaPro","Regular"],"كيف حالك؟ שלום!"],
    [["Thonburi","Thonburi","Regular"],"نحن هنا ... กุ้ง"],
    [["Wildjess","WildjessNormal","Normal"],"Shh… أَهْلاً שָׁלוֹם 123"],
    [["Arial Hebrew","ArialHebrew","Regular"],"نحن здесь! שלום"],
    [["Wildjess","WildjessNormal","Normal"],"مرحبا 今天"]
  ];
  for(const [font,text]of samples){
    const args={font,text,size:24,style:{tracking:40},fixed:true};
    const normal=await app.evaluate(render,args);
    assert.ok(normal.used>0,text+" (first draw)");
    await app.evaluate(()=>{
      const draw=TypeRDesktop.drawGlyphs;
      window.endFontResetTest=()=>{TypeRDesktop.drawGlyphs=draw;};
      TypeRDesktop.drawGlyphs=(...args)=>{
        window.__typerEvent("fonts-changed");
        return draw(...args);
      };
    });
    const after=await app.evaluate(render,args);
    await app.evaluate(()=>window.endFontResetTest());
    assert.ok(after.used>0,text+" (repaint)");
    assert.deepEqual(normal.box,after.box);
    assert.equal(Buffer.compare(Buffer.from(normal.data,"base64"),Buffer.from(after.data,"base64")),0);
  }
  assert.deepEqual(app.problems,[]);
});
