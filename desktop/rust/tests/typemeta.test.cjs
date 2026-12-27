"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Character metrics and OpenType variants against the shared font reader",{
  skip:!["linux","darwin"].includes(process.platform)
},async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/fonts.js"),"utf8");
  fs.writeFileSync(path.join(dir,"fonts.js"),source.replace("window.TypeRFonts = {",
    "window.readTypeData={readMeasures,readAlternates};window.TypeRFonts = {"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const samples=await app.evaluate(async large=>{
    if(!await TypeRDesktop.glyphReady)throw Error("Text engine unavailable");
    const list=await window.queryLocalFonts();
    window.filesUnderTest=large?list:list.filter((f,i)=>i<16||
      /^(HiraMinProN-W3|HiraginoSans-W3|TimesNewRomanPSMT|ArialMT|CDXAmraam-Italic|PingFangSC-Regular|LiberationSans|Helvetica)$/.test(f.postscriptName));
    return filesUnderTest.length;
  },!!process.env.TYPER_LARGE_TESTS);
  const stats={read:0,unmeasured:0,skipped:0,cff:0,space:0,kern:0,context:0,liga:0,copies:0,bytes:0};
  const problems=[];
  for(let i=0;i<samples;i+=12){
    const changes=await app.evaluate(async start=>{
      const D=TypeRDesktop,{readMeasures,readAlternates}=readTypeData;
      const nativeMeasures=D.fontMeasures,nativeFeatures=D.fontFeatures;
      const rows=[];
      for(const row of filesUnderTest.slice(start,start+12)){
        const name=row.postscriptName;
        const buffer=await D.installedFontBytes(row);
        if(buffer.byteLength>24*1024*1024){
          if(nativeMeasures(buffer)||nativeFeatures(buffer))throw Error("Oversized input");
          rows.push({skipped:1});continue;
        }
        let m,a;
        try{
          D.fontMeasures=D.fontFeatures=null;
          m=readMeasures(buffer);
          a=readAlternates(buffer);
        }finally{D.fontMeasures=nativeMeasures;D.fontFeatures=nativeFeatures;}
        const n=nativeMeasures(buffer),b=nativeFeatures(buffer);
        const metrics=v=>v&&[v.cap,v.bottom,v.spaceKerns&&[...v.spaceKerns]];
        const features=v=>v&&[v.calt,v.liga,typeof v.kept];
        const diff=[];
        if((m||n)&&JSON.stringify(metrics(m))!==JSON.stringify(metrics(n)))diff.push(["metrics",...[m,n].map(v=>
          v?[v.cap,v.bottom,v.spaceKerns?.size,v.spaceKerns&&[...v.spaceKerns].slice(0,2)]:null)]);
        if(JSON.stringify(features(a))!==JSON.stringify(features(b)))diff.push(["features",features(a),features(b)]);
        let copies=0;
        if(a.kept&&b?.kept){
          for(let choice=1;choice<=3;choice++){
            const expected=new Uint8Array(a.kept(!!(choice&1),!!(choice&2)));
            const found=new Uint8Array(b.kept(!!(choice&1),!!(choice&2)));
            let offset=0;
            while(offset<expected.length&&expected[offset]===found[offset])offset++;
            if(offset!==expected.length||found.length!==expected.length)diff.push(["bytes",choice,offset,expected[offset],found[offset]]);
            copies++;
          }
        }
        const original=await D.installedFontBytes(row);
        let at=0;
        const u=new Uint8Array(buffer),v=new Uint8Array(original);
        while(at<u.length&&u[at]===v[at])at++;
        if(at!==u.length||v.length!==u.length)diff.push(["mutated input",at]);
        rows.push({read:1,cff:+(u[0]===79&&u[1]===84),unmeasured:+!m,space:+!!m?.spaceKerns,kern:m?.spaceKerns?.size||0,context:+!!a.calt,liga:+!!a.liga,
          copies,bytes:copies*buffer.byteLength,problem:diff.length?[name,diff]:null});
      }
      return rows;
    },i,90000);
    for(const result of changes){
      if(result.problem)problems.push(result.problem);
      for(const k of Object.keys(stats))stats[k]+=result[k]||0;
    }
  }
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.read>0);
  assert.deepEqual(problems.slice(0,10),[]);
  assert.deepEqual(app.problems,[]);
});
