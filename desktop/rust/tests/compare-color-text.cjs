"use strict";
const {pairs}=require("./type-pairs.cjs");
const assert=require("node:assert/strict");
async function measure([names,texts,styles,sizes]){
  const PS=TypeRPhotoshop,{ops}=PS,F=TypeRFonts;
  await F.ready(names);
  const fonts=names.map(n=>F.get(n)).filter(Boolean).map(f=>[f.family,f.postScriptName,f.style]);
  const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
 const results=[];
 const sample=ops.newText(200,640,"A");
 for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
   const rec={pos:[fontName,fontPostScriptName,text],metrics:[]};
   for(const patch of styles)for(const size of sizes){
     const layer=structuredClone(sample),lt=layer.params.layerText;
     lt.textKey=text;lt.textStyleRange[0].to=text.length+1;lt.paragraphStyleRange[0].to=text.length+1;
     const style=lt.textStyleRange[0].textStyle;
     Object.assign(style,{size,impliedFontSize:size,fontName,fontPostScriptName,fontStyleName,ligature:true,contextualLigatures:true,fontCaps:"normal",syntheticBold:false,syntheticItalic:false,tracking:0},patch);
     const {relative}=PS.layoutLayer(layer,doc);
     const m=relative.lines[0].m;
     rec.metrics.push([size,m.advance,m.inkLeft,m.inkRight,m.ascent,m.descent]);
   }
   results.push(rec);
 }
 ops.closeDoc(doc);return results;
}

async function comparePaint(){
  const {start,workspace}=require("../benchmarks/common.cjs");
  const {launch}=require("./driver.cjs");
  const {render,compare}=require("./glyph-fixture.cjs");
  const sides=[];
  for(const target of ["electron","rust"]){
    const work=workspace();let app;
    try{
      app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target,work.profile);
      const data=[];
      for(const size of [13,16,24,38,64]){
        for(const text of ["🐕","👩🏼‍💻","🎨","SFX💥","AV🇫🇷","م 🐕 م","a 🐕 a","🐕🐕","👍🏻","愛👨‍👨‍👧‍👦","💥!","(🎨)","👩🏼‍💻م"]){
          const font=["Arial","ArialMT","Regular"];
          const out=await app.evaluate(render,{font,text,size,mode:"Smooth",stroke:0,fixed:true});
          data.push({size,text,out});
        }
      }
      sides.push(data);
      assert.deepEqual(app.problems,[]);
    }finally{await app?.close();work.remove();}
  }
  const scores=sides[0].map(({size,text,out},i)=>({size,text,...compare(out,sides[1][i].out)}));
  console.log("65 rendered lines",{
    bounds:Math.max(...scores.map(s=>s.box)),mean:scores.reduce((a,b)=>a+b.mean,0)/scores.length,
    peak:Math.max(...scores.map(s=>s.mean)),ink:Math.max(...scores.map(s=>Math.abs(s.ink)))
  });
  for(const s of scores)assert.ok(s.box<=1&&s.mean<5&&Math.abs(s.ink)<6.5,JSON.stringify(s));
}
(async()=>{
  assert.equal(process.platform,"darwin");
  const mixed=await pairs(measure,[
    ["GeezaPro","ArialMT","Bangers-Regular","WildjessNormal","Thonburi","ArialHebrew","KohinoorDevanagari-Regular","AvenirNext-Regular","SukhumvitSet-Text","Georgia","TimesNewRomanPSMT"],
    ["م 🐕 م","ن🐕ا","🐕","👩🏼‍💻","a 🐕 a","A🐕B","🐕‍🦺","❤️","☺️","✨","💥","🎨","⚠️","🗯️","א 🐕 א","न ✨ न","🎨 ا","🎨 🐕","💥🐕🎨","🐕︎","Aa 🇫🇷","AAA #️⃣","12⃣3","SFX💥","(🐕)","🐕🐕","🐕!","🥹","😭…","👪","🇫🇷..","🙈","😂😂😂","👩‍👩‍👧‍👦","👇🏽","👍🏻"],
    [{},{"tracking":40},{"ligature":false},{"syntheticItalic":true}],[16,38,72]]);
  const scales=await pairs(measure,[["ArialMT"],["🐕","👩🏼‍💻","🇫🇷"],
    [{},{tracking:40},{syntheticItalic:true}],
    Array.from({length:320},(_,i)=>1+i/8).concat(Array.from({length:216},(_,i)=>41+i))]);
  console.log({mixed,scales});
  for(const stats of [mixed,scales]){
    assert.ok(stats.width<.002);
    assert.ok(stats.ink<.002);
  }
  assert.equal(scales.count,4824);
  assert.equal(mixed.count,4752);
  await comparePaint();
})().catch(err=>{console.error(err);process.exitCode=1;});
