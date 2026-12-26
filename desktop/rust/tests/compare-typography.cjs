"use strict";
// Compare the geometry that positions the letters and keeps them centred
// during a size/face change, independently of platform rasterization.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
async function measure(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const texts=[
    "C'", "'E", "ES", "ST", "T ", " T", "TO", "OU",
    "UT", " ?", "?!", "C'EST", "TOUT", "TOUT ?!", "C'EST TOUT", "T T",
    "L’A", "V A", " A", "A ", "V ", " A ", "W ", " W",
    " F", "MAIS…", "Tu sais quoi ?", "GARE !", "PAM", "ENCORE ?", "LES DEUX.", "C'EST ÇA !",
    "VRAIMENT ?", "POURQUOI", "OK.", "Clic !", "DÉJÀ ?", "ÉTÉ…", "… ÉÈ", "Hopla !",
    "BAM! PÉTÉ", "Que se passe-t-il ?", "Fifi fi", "AV", "Sakushi", "Hé ?", "C'EST TOUT ?!", "Hello!",
    "SANS", "?!", "…", "C'est fait.", "Le retour", "Pfiou…", "Quoi ?!", "KRRR",
    "Ouais ?", "<abc>", "SFX", "À CE MOMENT…", "8", "O",  "Épée", "Super…"
  ];
  const fonts=TypeRFonts.BUILTIN.map(f=>[f.family,f.postScriptName,f.style]);
  if((await window.queryLocalFonts({postscriptNames:["ArialMT"]})).length)fonts.push(["Arial","ArialMT","Regular"]);
  await TypeRFonts.ready(fonts.map(f=>f[1]));
  await document.fonts.ready;

  const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
  const results=[];
  const base=ops.newText(200,640,"A");
  for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
    const sample={pos:[fontName,fontPostScriptName,text],metrics:[]};
    for(const size of [13,24,31,38,49,89,6.501,13.21,17.355,24.5,31.76,38.125,49.12,89.999,249.63,294.4444]){
      const layer=structuredClone(base);
      const lt=layer.params.layerText;
      lt.textKey=text;lt.textStyleRange[0].to=text.length+1;lt.paragraphStyleRange[0].to=text.length+1;
      const style=lt.textStyleRange[0].textStyle;
      Object.assign(style,{size,impliedFontSize:size,fontName,fontPostScriptName,fontStyleName});
      const {relative}=PS.layoutLayer(layer,doc);
      const m=relative.lines[0].m;
      sample.metrics.push([size,m.advance,m.inkLeft,m.inkRight,m.ascent,m.descent]);
    }
    results.push(sample);
  }
  ops.closeDoc(doc);
  return results;
}

async function read(name){
  const temp=workspace();
  let app;
  try{
    app=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(temp):await start(name,temp.profile);
    const results=await app.evaluate(measure);
    assert.deepEqual(app.problems,[]);
    return results;
  }finally{if(app)await app.close();temp.remove();}
}
(async()=>{
  const expected=await read("electron"),found=await read("rust");
  assert.ok(expected.length>=256);
  assert.deepEqual(found.map(r=>r.pos),expected.map(r=>r.pos));
  let n=0,max=0;
  for(const [i,row] of expected.entries())for(const [j,g] of row.metrics.entries()){
    const m=found[i].metrics[j];
    const error=Math.max(...m.map((v,k)=>Math.abs(v-g[k])));
    assert.ok(error<.001,JSON.stringify({error,case:row.pos,expected:g,found:m}));
    max=Math.max(max,error);
    n++;
  }
  console.log(n+" style/size samples, maximum difference "+max+" px");
})().catch(err=>{console.error(err);process.exitCode=1;});
