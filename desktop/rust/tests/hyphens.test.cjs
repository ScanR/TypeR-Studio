"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const path=require("node:path"),fs=require("node:fs");
const {launch,workspace}=require("./driver.cjs");
const {words,codes}=require("./dictionary-fixture.cjs");
test("Automatic hyphenation in all ten dictionaries and manual French syllables",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/hyphenation.js"),"utf8");
  const reference=source.replace("window.TypeRHyphenation = ","window.HyphenReference = ")
    .replace("window.TypeRDesktop?.layout?.dictionary?.(language)","undefined");
  fs.writeFileSync(path.join(dir,"hyphenation.js"),source.replace("{ LANGUAGES,","{ native: l => !!hyphenators.get(l)?.native, LANGUAGES,")+"\n"+reference);
  const app=await launch(work);t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const outcomes=[];
  for(const lang of codes){
    await t.test("Pattern weights and exceptions "+lang,async()=>{
      const list=words(lang,!!process.env.TYPER_LARGE_TESTS);
      const result=await app.evaluate(async({lang,list})=>{
        const D=TypeRHyphenation,J=HyphenReference;
        await Promise.all([J.load(lang),D.load(lang),D.load(lang)]);
        if(!D.native(lang))throw Error("Dictionary was not loaded by Rust "+lang);
        const compare=word=>hy=>[hy.patternCuts(word,lang),hy.breakPoints(word,lang),hy.breakPoints(word,lang,true)];
        const mismatches=[];
        let checks=0,spots=0;
        for(const word of list){
          const a=compare(word)(J),b=compare(word)(D);
          checks+=a.length;
          spots+=a[0].length;
          if(JSON.stringify(a)!==JSON.stringify(b)&&mismatches.length<4)mismatches.push({word,a,b});
        }
        return {checks,spots,mismatches};
      },{lang,list},60000);
      outcomes.push(result);
      t.diagnostic(lang+" "+result.checks+" checks, "+result.spots+" dictionary breaks");
      assert.deepEqual(result.mismatches,[]);
      assert.ok(result.spots>30);
    });
  }
  t.diagnostic(outcomes.reduce((sum,o)=>sum+o.checks,0)+" comparisons");
  assert.deepEqual(app.problems,[]);
});
