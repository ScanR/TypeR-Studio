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
  assert.deepEqual(app.problems,[]);
});
