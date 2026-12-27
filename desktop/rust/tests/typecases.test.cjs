"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {render,fonts}=require("./glyph-fixture.cjs");

test("Styles and fonts used outside the final raster",{
  skip:!["linux","darwin"].includes(process.platform)
},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("The inserted non-joiner has no tracking, and capitals use the uppercase advance",async()=>{
    for(const font of fonts.slice(0,4)){
      const sample=await app.evaluate(async ([fontName,fontPostScriptName,fontStyleName])=>{
        const f=TypeRFonts.get(fontPostScriptName);
        const measure=(text,opts,size=24,t=0)=>TypeRDesktop.measureGlyphs(f,opts,text,size,t).width;
        const off={ligature:false};
        return {
          spaced:measure("I‌L F‌A‌I‌T",off,24,.075)-measure("I‌L F‌A‌I‌T",off),
          small:measure("fait",{fontCaps:"smallCaps"}),
          upper:measure("FAIT",{},17)
        };
      },font);
      assert.ok(Math.abs(sample.spaced-7*24*.075)<.00001);
      assert.ok(Math.abs(sample.upper-sample.small)<.0005,JSON.stringify(sample));
    }
  });
  for(const [kind,style]of Object.entries({
      italic:{syntheticItalic:true},small:{fontCaps:"smallCaps"},
      narrow:{horizontalScale:85,verticalScale:135},tracking:{ligature:false,tracking:-45},
      bold:{syntheticBold:true},extra:{syntheticBold:true,extraBold:true}})){
    await t.test(kind+" retains visible accents and produces native coverage for the final stroke",async()=>{
      for(const size of [13,24,49]){
        const v=await app.evaluate(render,{font:fonts[0],text:"Été !",size,style,mode:"Smooth",stroke:1.5});
        assert.ok(v.attempted&&v.used===v.attempted&&v.mass>size*size*130);
        const [l,top,r,bottom]=v.box;
        assert.ok(l>0&&top>0&&r<539&&bottom<179);
        if(size===49&&kind==="extra")assert.ok(top<=46);
      }
    });
  }
  await t.test("The picker and text input see the registered program even if local() silently substitutes a font",async()=>{
    // A snapshot of real Font Book faces is read-only. Add a synthetic
    // entry for systems with only bundled fonts and no user font folder.
    const options=await app.evaluate(async large=>{
      const F=TypeRFonts,D=TypeRDesktop;
      const list=await window.queryLocalFonts();
      const names=list.filter(f=>!F.BUILTIN.some(b=>f.postscriptName===b.postScriptName)&&
        D.preferFontFile({byteLength:1},f)).map(f=>f.postscriptName);
      const hand=list.find(f=>/^(ArialMT|LiberationSans)$/.test(f.postscriptName))||list[0];
      if(!hand)return [];
      const bytes=await D.installedFontBytes(hand);
      const ps="TestFace-Unregistered";
      const entry={fullName:"Unregistered Test",family:"Test Face",style:"Regular",postscriptName:ps,blob:async()=>new Blob([bytes])};
      const real=window.queryLocalFonts;
      window.queryLocalFonts=async arg=>[...(await real(arg)),entry];
      await F.useInstalled();
      return [ps,...(large?names:names.slice(0,12))];
    },!!process.env.TYPER_LARGE_TESTS);
    const errors=[];
    let checked=0;
    for(let i=0;i<options.length;i+=12){
      const result=await app.evaluate(async names=>{
        const rows=(await window.queryLocalFonts({postscriptNames:names})).filter(f=>names.includes(f.postscriptName));
        const F=TypeRFonts,D=TypeRDesktop;
        await F.ready(names);
        const canvas=document.createElement("canvas");
        canvas.width=640;canvas.height=100;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        const paint=css=>{
          ctx.clearRect(0,0,640,100);
          ctx.font='74px "' + css + '", "Wildjess", sans-serif';
          ctx.fillText("QfIl7a !光",16,75);
          return new Uint32Array(ctx.getImageData(0,0,640,100).data.buffer);
        };
        let checked=0;
        const failures=[];
        for(const entry of rows){
          const ps=entry.postscriptName,font=F.get(ps);
          if(!font?.ready){failures.push([ps,"not ready"]);continue;}
          const bytes=await (D.installedFontBytes(entry)||(await entry.blob()).arrayBuffer());
          const header=new DataView(bytes);
          if(bytes.byteLength>24*1024*1024)continue;
          // Named instances can differ from the default axes by design.
          const count=header.getUint16(4);
          if(Array.from({length:count},(_,i)=>header.getUint32(12+i*16)).includes(0x66766172))continue;
          const family="Raw-"+ps;
          let raw;
          try{
            raw=await new FontFace(family,bytes).load();
            document.fonts.add(raw);
            const ref=paint(family),actual=paint(font.css);
            if(!actual.every((p,i)=>ref[i]===p))failures.push([ps,"shape"]);
            checked++;
          }finally{if(raw)document.fonts.delete(raw);}
        }
        return {checked,failures};
      },options.slice(i,i+12),60000);
      errors.push(...result.failures);checked+=result.checked;
    }
    t.diagnostic(checked+" registered CSS faces compared with their raw data");
    assert.deepEqual(errors.slice(0,8),[]);
    assert.ok(checked>0);
  });
  assert.deepEqual(app.problems,[]);
});
