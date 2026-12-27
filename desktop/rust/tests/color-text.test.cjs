"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const {render,compare}=require("./glyph-fixture.cjs");

test("Color glyphs share the same caret, Arabic direction and small bitmap sizes as a PSD line",
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace();let app;
  try{
    app=await launch(work);
    const all=await app.evaluate(async()=>{
      await TypeRFonts.ready(["ArialMT"]);
      const f=TypeRFonts.get("ArialMT"),D=TypeRDesktop;
      const style={ligature:true,contextualLigatures:true,fontCaps:"normal",syntheticItalic:false};
      const read=(text,size,tracking=0,rtl=false)=>{
        const m=D.measureGlyphs(f,style,text,size,tracking,false,false,"en",rtl);
        return m&&[m.width,m.actualBoundingBoxLeft,m.actualBoundingBoxRight,
          m.actualBoundingBoxAscent,m.actualBoundingBoxDescent,m.parts?.map(p=>p.text)];
      };
      return {
        family:read("👩🏼‍💻",16),small:read("👍🏻",8),large:read("🐕",128),
        key:read("1️⃣",38),colored:read("☀️",20),
        pair:read("🐕🇫🇷",38,.04),arabic:read("👩🏼‍💻م",38,0,true),joined:read("ن🐕ا",38,.04),
        plain:read("ن🐕ا",38),letters:read("AV🇫🇷...",38)
      };
    });
    assert.deepEqual(all.family,[20,1,21,17,5,["👩🏼‍💻"]]);
    assert.deepEqual(all.small,[10,1,11,9,3,["👍🏻"]]);
    assert.deepEqual(all.large,[128,1,130,114,18,["🐕"]]);
    assert.deepEqual(all.key,[38,1,40,35,6,["1️⃣"]]);
    assert.deepEqual(all.colored,[22,1,23,20,5,["☀️"]]);
    assert.deepEqual(all.pair[5],["🐕","🇫🇷"]);
    assert.ok(Math.abs(all.pair[0]-79.04)<.001);
    assert.deepEqual(all.arabic[5],["م","👩🏼‍💻"]);
    assert.deepEqual(all.letters[5],["AV","🇫🇷","..."]);
    assert.ok(Math.abs(all.joined[0]-all.plain[0])<.001);
    for(const text of ["🐕","🐕🐕","👩🏼‍💻م","a 🐕 a","م 🐕 م"]){
      const params={font:["Arial","ArialMT","Regular"],text,size:16,mode:"Smooth",stroke:0,fixed:true};
      const first=await app.evaluate(render,params);
      const second=await app.evaluate(render,params);
      assert.ok(first.mass>1000);
      assert.equal(compare(first,second).max,0);
      if(text==="🐕")assert.ok(first.box[2]-first.box[0]<=16,JSON.stringify(first.box));
    }
    assert.deepEqual(app.problems,[]);
    t.diagnostic("Bitmap strike, visual order, flags, modifiers and tracking stops verified");
  }finally{await app?.close();work.remove();}
});
