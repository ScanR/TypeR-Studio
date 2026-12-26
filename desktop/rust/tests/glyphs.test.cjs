"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {fonts,render}=require("./glyph-fixture.cjs");
test("Font programs, Unicode layout and final type coverage in the system WebView",
  {skip:!["linux","darwin"].includes(process.platform)},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.glyphReady),true);
  for(const font of fonts.slice(0,4)){
    await t.test(font[1]+" keeps fractional advances over the full line",async()=>{
      const rows=await app.evaluate(async ([fontName,fontPostScriptName,fontStyleName])=>{
        const style={fontName,fontPostScriptName,fontStyleName};
        await TypeRFonts.ready([fontPostScriptName]);
        const face=TypeRFonts.resolve(style);
        const metrics=(t,s)=>TypeRDesktop.measureGlyphs(face,style,t,s,0);
        const line="BAM! PÉTÉ… LE RETOUR";
        const a=metrics(line,13),b=metrics(line,89);
        const baseline=metrics(line,24);
        const tracked=TypeRDesktop.measureGlyphs(face,style,line,24,.03);
        const missing=metrics("\u0378",18);
        const contextual=metrics("العربية",18);
        const expected=line.length*.03*24;
        return {small:a.width,big:b.width,baseline,track:tracked.width-baseline.width,expected,
          fallback:!missing&&!contextual};
      },font);
      // Bundled fonts have 1,000 units per em. FreeType stores its
      // scale as a fixed-point integer with 16 fractional bits.
      const size=px=>process.platform==="linux"?Math.round(px*64*65536/1000)*1000/(64*65536):px;
      assert.ok(Math.abs(rows.small/size(13)-rows.big/size(89))<1e-10);
      assert.ok(Math.abs(rows.track-rows.expected)<1e-6);
      assert.ok(rows.baseline.width>100&&rows.baseline.actualBoundingBoxAscent>10);
      assert.ok(rows.fallback);
    });
    for(const mode of ["Smooth","Sharp","Strong","Crisp","None"]){
      await t.test(font[1]+" · "+mode,async()=>{
        const result=await app.evaluate(render,{font,size:24,mode,text:"BAM! PÉTÉ\rLe R 88",stroke:mode==="Strong"?3:0});
        assert.ok(result.used>0&&result.mass>50000);
        const [l,top,r,b]=result.box;
        assert.ok(l>0&&top>0&&r<539&&b<179);
        if(mode==="None")assert.ok(Buffer.from(result.data,"base64").every(v=>v===0||v===255));
      });
    }
  }
  await t.test("Complex scripts or a missing glyph keep the complete canvas path",async()=>{
    for(const text of ["مرحبا بالعالم","漫画","A\u0301, c'est fait !","Salut ☕"]){
      const params={text,size:31,mode:"Smooth",font:fonts[0]};
      const expected=await app.evaluate(render,{...params,native:false});
      const actual=await app.evaluate(render,params);
      assert.equal(actual.mass,expected.mass);
      assert.ok(Buffer.from(actual.data,"base64").equals(Buffer.from(expected.data,"base64")));
    }
  });
  await t.test("The fallback face only supplies absent letters",async()=>{
    const result=await app.evaluate(async()=>{
      await TypeRDesktop.glyphReady;
      const style={fontName:"Wildjess",fontPostScriptName:"WildjessNormal",fontStyleName:"Normal"};
      const face=TypeRFonts.resolve(style);
      const m=text=>TypeRDesktop.measureGlyphs(face,style,text,31,0);
      if(!m("À"))return null;
      return [m("DÉJÀ ?").width,m("DÉJ").width+m("À").width+m(" ?").width];
    });
    if(!result && process.platform==="linux")return t.diagnostic("No system font for Latin accents");
    assert.ok(result&&Math.abs(result[0]-result[1])<.001);
  });
  assert.deepEqual(app.problems,[]);
});
