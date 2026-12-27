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
          missing:!missing,arabic:contextual?.width||0};
      },font);
      // Bundled fonts have 1,000 units per em. FreeType stores its
      // scale as a fixed-point integer with 16 fractional bits.
      const size=px=>process.platform==="linux"?Math.round(px*64*65536/1000)*1000/(64*65536):px;
      assert.ok(Math.abs(rows.small/size(13)-rows.big/size(89))<1e-10);
      assert.ok(Math.abs(rows.track-rows.expected)<1e-6);
      assert.ok(rows.baseline.width>100&&rows.baseline.actualBoundingBoxAscent>10);
      assert.ok(rows.missing);
      if(process.platform==="darwin")assert.ok(rows.arabic>30);
      else assert.equal(rows.arabic,0);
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
  await t.test("Thick strokes have no unpainted rings inside punctuation",async()=>{
    const result=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS;
      const doc=ops.newDocument({name:"Outline",width:800,height:600,resolution:72});
      let tested=0;
      const faults=[];
      try{
        for(const name of ["WildjessItalic","WildjessNormal","CourierNewPSMT","AvenirNext-UltraLight"]){
          if(!await TypeRFonts.ensure(name))continue;
          for(const text of ["Ah... I","…","Iil oOo?"]){
            const layer=ops.newText(300,240,text);
            ops.setTextStyle([layer.id],{size:40,fontPostScriptName:name});
            const run=doc.state.layers.find(l=>l.id===layer.id);
            const plain=PS.visualOf(run,doc);
            const stroke={enabled:true,position:"outer",size:8,color:{r:255,g:255,b:255}};
            const bold=PS.visualOf({...run,stroke},doc);
            const {width:w,height:h}=bold.canvas;
            const ctx=PS.newCanvas(w,h).getContext("2d");
            ctx.drawImage(plain.canvas,plain.x-bold.x,plain.y-bold.y);
            const ref=ctx.getImageData(0,0,w,h).data;
            const pixels=bold.canvas.getContext("2d").getImageData(0,0,w,h).data;
            let holes=0,ink=0;
            for(let i=3;i<ref.length;i+=4){
              if(ref[i]<145)continue;
              ink++;
              for(let y=-7;y<=7;y++)for(let x=-7;x<=7;x++){
                if(x*x+y*y<=49&&pixels[i+4*(y*w+x)]<120)holes++;
              }
            }
            if(holes)faults.push({name,text,holes});
            if(ink)tested++;
          }
        }
        return {faults,tested};
      }finally{ops.closeDoc(doc);}
    });
    assert.ok(result.tested>=5);
    assert.deepEqual(result.faults,[]);
  });
  await t.test("Resolved scripts use outlines and unknown symbols preserve the complete canvas path",async()=>{
    for(const text of ["مرحبا بالعالم","漫画","A\u0301, c'est fait !","Salut ☕","Salut 🐕","Non assigné \u0378"]){
      const params={text,size:31,mode:"Smooth",font:fonts[0]};
      const expected=await app.evaluate(render,{...params,native:false});
      const actual=await app.evaluate(render,params);
      if(text.startsWith("A\u0301")||process.platform==="darwin"&&["مرحبا بالعالم","漫画"].includes(text)){
        assert.ok(actual.used>0&&actual.mass>10000);
        if(text.startsWith("A\u0301")){
          const composed=await app.evaluate(render,{...params,text:text.normalize("NFC")});
          assert.ok(Buffer.from(actual.data,"base64").equals(Buffer.from(composed.data,"base64")));
        }
        continue;
      }
      assert.equal(actual.used,0);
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
