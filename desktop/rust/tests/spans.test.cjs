"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {fonts}=require("./glyph-fixture.cjs");
test("Reusing the shaper at safe boundaries", {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const size=process.env.TYPER_LARGE_TESTS?8:3;
  const faces=fonts.slice(0,4);
  if(process.platform==="darwin")faces.push(fonts[4]);
  for(const font of faces){
    await t.test("Safe widths equal independently shaped spans in "+font[1],async()=>{
      const rows=await app.evaluate(async({font:[fontName,fontPostScriptName,fontStyleName],size})=>{
        await TypeRFonts.ready([fontPostScriptName]);
        const D=TypeRDesktop;
        const base={fontName,fontPostScriptName,fontStyleName};
        const face=TypeRFonts.resolve(base);
        let used=0,unsafe=0,skipped=0,first;
        for(let i=0;i<size;i++){
          const style={...base,autoKern:i%2?"manual":"normal",ligature:i%4!==1,contextualLigatures:i%3===0};
          const z=[24,31.599,73.125,8.214,132,34.49,506.45,100][i],tracking=[0,.03,-.014][i%3];
          for(const text of ["AV fi We WOW! office foot...","I‌L F‌A‌I‌T", "Il fait si froid ici !","lumière ici, TU VAS OÙ ?","really no ligature AFFLECK","BAM... SAY FI, KNOCK!","TATATAWAYA, WA/TO. Y...","ffl - ff - ffi - ffI kg ffffI"]){
            const trial=D.glyphSpans(face,style,text,z,tracking);
            if(!trial){skipped++;continue;}
            for(let a=0;a<text.length;a++)for(let b=a+1;b<=text.length;b++){
              const got=trial(a,b);
              if(!Number.isFinite(got)){unsafe++;continue;}
              const expected=D.measureGlyphs(face,style,text.slice(a,b),z,tracking)?.width;
              if(got!==expected&&!first)first={text,a,b,got,expected,i,z,tracking};
              used++;
            }
          }
        }
        const previous=D.glyphSpans(face,base,"ABAA BBB",18,0);
        const next=D.glyphSpans(face,base,"ABAA DDD",18,0);
        if(!next||!previous||!Number.isNaN(previous(0,4)))throw Error("Stale width index");
        return {used,unsafe,skipped,first};
      },{font,size},60000);
      t.diagnostic(JSON.stringify(rows));
      assert.equal(rows.first,undefined,JSON.stringify(rows.first));
      assert.ok(rows.used>1000);
    });
  }
  await t.test("changing font size and tracking in hot paragraph callbacks does not corrupt widths",async t=>{
    const report=await app.evaluate(async n=>{
      const D=TypeRDesktop,style={fontName:"Wildjess",fontPostScriptName:"WildjessNormal",fontStyleName:"Normal",
        fontCaps:"normal",ligature:true};
      const phrase="Aujourd’hui, lorsqu’il retrouvera l’écharpe, presqu’île et jusqu’ici.";
      await TypeRFonts.ready([style.fontPostScriptName]);
      const font=TypeRFonts.resolve(style);
      let count=0,max=0;
      for(let i=0;i<n;i++){
        const size=[16,19.235*120/72,16*120/72,31.599,256.7,512.99,119.35,8.214][i%8];
        const tracking=[0,-.045,.04][i%3];
        const span=D.glyphSpans(font,style,phrase,size,tracking);
        if(!span)throw Error("Missing paragraph widths");
        for(const [a,b] of [[0,12],[0,22],[6,12],[13,22],[0,phrase.length],[68,69]]){
          const got=span(a,b);
          if(!Number.isFinite(got))continue;
          const expected=D.measureGlyphs(font,style,phrase.slice(a,b),size,tracking)?.width;
          if(got!==expected)return {i,size,tracking,got,expected,a,b};
          max=Math.max(max,Math.abs(got));
          count++;
        }
      }
      return {count,max};
    },size>3?3600:540,100000);
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.count>2000&&report.max<50000,JSON.stringify(report));
  });
  assert.deepEqual(app.problems,[]);
});
