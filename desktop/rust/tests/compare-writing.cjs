"use strict";
// Compare connected strokes, fallback signs, reordered marks and
// changes of direction at page resolution. Cases are paired as they
// finish to keep memory independent of how many fonts are covered.
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const {start}=require("../benchmarks/common.cjs");
const {compare,render}=require("./glyph-fixture.cjs");
const {words:texts,languages:langs}=require("./writing.cjs");
const picked={ar:["GeezaPro","ArialMT","Damascus"],he:["ArialHebrew","Raanana"],th:["Thonburi","Ayuthaya"],hi:["KohinoorDevanagari-Regular","DevanagariSangamMN"],latin:["ArialMT","Bangers-Regular"]};
async function setup(names){
  await TypeRFonts.ready(names);
  return names.map(n=>{
    const f=TypeRFonts.get(n);
    return f&&[f.family,f.postScriptName,f.style];
  });
}
(async()=>{
  const works=[workspace(),workspace()];
  const apps=[];
  const samples=[];
  try{
    apps.push(await start("electron",works[0].profile));
    apps.push(await (process.env.TYPER_BENCH_RELEASE?start("rust",works[1].profile):launch(works[1])));
    const list=Object.values(picked).flat();
    const [fonts,found]=await Promise.all(apps.map(app=>app.evaluate(setup,list)));
    assert.deepEqual(found,fonts);
    for(const [key,names] of Object.entries(picked))for(const name of names){
      const font=fonts[list.indexOf(name)];
      if(!font)continue;
      for(const text of texts[key]){
        const styles=[{},{tracking:40},{syntheticBold:true},{ligature:false},{syntheticItalic:true}];
        for(const [variant,style] of styles.entries()){
          const sample={font,size:27,text,fixed:!!variant,style:{...style,textLanguage:langs[key]}};
          const [a,b]=await Promise.all(apps.map(app=>app.evaluate(render,sample)));
          samples.push({name,text,variant,native:!!b.used,...compare(a,b)});
        }
      }
    }
    for(const app of apps)assert.deepEqual(app.problems,[]);
  }finally{
    await Promise.all(apps.map(app=>app.close()));
    for(const work of works)work.remove();
  }
  if(process.env.TYPER_TEXT_REPORT)require("node:fs").writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify(samples,null,2));
  assert.ok(samples.length>=1200);
  for(let i=0;i<5;i++){
    const rows=samples.filter(r=>r.variant===i);
    const max=k=>Math.max(...rows.map(s=>Math.abs(s[k])));
    console.log("style",i,rows.length,"mean",max("mean"),"ink",max("ink"),"box",max("box"),"position",max("position"));
  }
  const bad=samples.filter(r=>!r.native||r.position>.01||r.mean>3||r.box>1||Math.abs(r.ink)>2);
  assert.equal(bad.length,0,JSON.stringify(bad.slice(0,4)));
})().catch(err=>{console.error(err);process.exitCode=1;});
