"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const {render,compare}=require("./glyph-fixture.cjs");
const systems=["ArialMT","AvenirNext-Regular","CDXAmraam-Italic","TimesNewRomanPSMT"];
const examples=["Clic !","ffl et fi","Été !","I JUST","Ah... I"];
const styles={italic:{syntheticItalic:true},small:{fontCaps:"smallCaps"},tracked:{tracking:60},tight:{tracking:-40,ligature:false},bold:{syntheticBold:true},extra:{syntheticBold:true,extraBold:true},scale:{horizontalScale:85,verticalScale:135}};
async function read(target){
  const work=workspace();let app;
  try{
    app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target,work.profile);
    const fonts=await app.evaluate(async systems=>{
      const have=await window.queryLocalFonts();
      const names=systems.map(ps=>have.find(f=>f.postscriptName===ps)).filter(Boolean);
      await TypeRFonts.ready(names.map(f=>f.postscriptName));
      return TypeRFonts.BUILTIN.filter(f=>["WildjessNormal","Bangers-Regular"].includes(f.postScriptName)).map(f=>[f.family,f.postScriptName,f.style])
        .concat(names.map(f=>[f.family,f.postscriptName,f.style]));
    },systems);
    await app.evaluate(async({fonts,styles})=>{
      const F=TypeRFonts;
      for(let i=0;i<4;i++){
        for(const [,name]of fonts)for(const opt of Object.values(styles))F.variantOf(F.get(name),opt.ligature!==false,opt.contextualLigatures!==false,!!(opt.tracking||opt.syntheticBold));
        await document.fonts.ready;await new Promise(r=>setTimeout(r,60));
      }
    },{fonts,styles});
    const out=[];
    for(const font of fonts)for(const [kind,style]of Object.entries(styles))for(const [i,text]of examples.entries()){
      const size=i%2?24:49;
      const args={font,text,style,size,mode:"Smooth",stroke:i%2?1.5:0,vertical:false};
      const value=await app.evaluate(render,args);
      out.push({font:kind,ps:font[1],size,text,value});
    }
    assert.deepEqual(app.problems,[]);
    return out;
  }finally{if(app)await app.close();work.remove();}
}
(async()=>{
  const base=await read("electron"),rust=await read("rust");
  const rows=base.map(({font,ps,size,text,value},i)=>({font,ps,size,text,used:rust[i].value.used,attempted:rust[i].value.attempted,...compare(value,rust[i].value)}));
  assert.ok(base.length>=70);
  assert.deepEqual(base.map(({font,ps,size,text})=>[font,ps,size,text]),rust.map(({font,ps,size,text})=>[font,ps,size,text]));
  for(const name of new Set(rows.map(r=>r.font))){
    const items=rows.filter(r=>r.font===name);
    const stats=k=>[items.reduce((s,r)=>s+Math.abs(r[k]),0)/items.length,Math.max(...items.map(r=>Math.abs(r[k])))].map(n=>n.toFixed(3)).join("/");
    console.log(name,items.filter(r=>r.used).length,items.length,"mean",stats("mean"),"box",stats("box"),"ink",stats("ink"),"anchor",stats("position"));
  }
  for(const r of rows){
    assert.ok(r.used&&r.attempted===r.used&&r.position<.001&&r.box<=1&&r.mean<4&&Math.abs(r.ink)<2,JSON.stringify(r));
  }
  if(process.env.TYPER_TEXT_REPORT)fs.writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify(rows,null,2));
})().catch(err=>{console.error(err);process.exitCode=1;});
