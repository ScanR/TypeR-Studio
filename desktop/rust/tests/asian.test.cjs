"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./asian-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("East Asian punctuation, numeral pairs and editable style ranges",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const read=f=>fs.readFileSync(path.resolve(__dirname,"../../../web",f),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),read("photoshop.js").replace("window.TypeRPhotoshop = {",
    "window.readStyles={splitLines};window.TypeRPhotoshop = {"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.asianFixture="+make);
  await app.evaluate(()=>{
    const D=TypeRDesktop,native=D.layout,C=TypeRCJK;
    if(!native.asian||!native.split)throw Error("Missing Rust text support");
    window.asianCompare=lt=>{
      const text=lt.textKey;
      const capture=()=>{
        const breaks=C.breaksOf(text),pairs=C.pairsOf(text);
        const lines=readStyles.splitLines(lt);
        for(const row of lines)for(const run of row)if(run.style.id!==undefined&&
          !lt.textStyleRange.some(range=>range.textStyle===run.style))throw Error("Style identity");
        return JSON.stringify([breaks&&Array.from(breaks),pairs,lines.map(row=>row.map(run=>[run.text,run.style.id,run.vertical]))]);
      };
      let first,second,active=0;
      try{
        D.layout=null;first=capture();
        D.layout={...native,asian(...args){const found=native.asian(...args);if(found===undefined)throw Error("Missing punctuation");active++;return found;},
          split(...args){const found=native.split(...args);if(!found)throw Error("Missing style engine");active++;return found;}};
        second=capture();
      }finally{D.layout=native;}
      if(first!==second){
        let at=0;while(first[at]===second[at]&&at<first.length)at++;
        throw Error("Line break or style "+at+" "+JSON.stringify([first.slice(at-25,at+64),second.slice(at-25,at+64)]));
      }
      return active;
    };
    window.breaksCompare=txt=>{
      let ref,got;
      try{
        D.layout=null;ref=C.breaksOf(txt);
        D.layout=native;got=C.breaksOf(txt);
      }finally{D.layout=native;}
      if(ref?.size!==got?.size||ref&&[...ref].some(at=>!got.has(at))){
        for(let i=1;i<txt.length;i++)if(!!ref?.has(i)!==!!got?.has(i))throw Error("Before "+Array.from(txt.slice(i-6,i+5),c=>c.codePointAt(0).toString(16)).join(",")+" ref="+ref?.has(i));
        throw Error("Break set");
      }
      return ref?.size||0;
    };
  });
  const large=!!process.env.TYPER_LARGE_TESTS;
  await t.test("all character classes with both quote directions and tabs",async()=>{
    const result=await app.evaluate(large=>{
      let checked=0;
      const add=u=>"語“"+u+"”a "+u+"「水」";let chunk="";
      for(let i=0;i<0x110000;i++){
        if(!large&&i>=65536&&i%97!==0)continue;
        chunk+=add(String.fromCodePoint(i));checked++;
        if(chunk.length>=13731){breaksCompare(chunk);chunk="";}
      }
      breaksCompare(chunk);
      return checked;
    },large,120000);
    t.diagnostic("Unicode positions "+result);
    assert.ok(result>=65536);
  });
  let samples=0;
  for(let k=0;k<(large?34:8);k++)await t.test("style combinations "+k,async()=>{
    samples+=await app.evaluate(k=>{
      let total=0;
      for(let i=0;i<14;i++){
        const input=asianFixture(k*14+i,k*17+113);
        total+=asianCompare(input);
      }
      return total;
    },k);
  });
  t.diagnostic("Break, pair and range calls "+samples);
  await t.test("places that cannot be split and orphaned UTF-16 units",async()=>{
    await app.evaluate(()=>{
      for(const text of ["","12% 13,37 12:45 !!!? 99.","\n\n","漢字々、！！『a」語","🐕\uDE14a\uD800\u0301 éำຳ","目っ、\t14歳\n３８\n\n𠀀?!","a🇯🇵b", "…二……三…"]){
        const ranges=Array.from({length:text.length},(_,i)=>({from:i,to:i+1,textStyle:{id:i}}));
        asianCompare({textKey:text,textStyleRange:ranges});
      }
    });
  });
  assert.deepEqual(app.problems,[]);
});
