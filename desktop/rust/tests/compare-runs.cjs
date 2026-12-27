"use strict";
// Load each built-in italic in a fresh process. Old Electron releases
// accidentally reuse the first "noliga" in a CSS family for its siblings.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
async function measure(only){
 const PS=TypeRPhotoshop,{ops}=PS;
 const names=["ArialMT","HelveticaNeue","AvenirNext-Regular","CourierNewPSMT","CDXAmraam-Italic","TimesNewRomanPSMT","GillSans","HiraMinProN-W3","Menlo-Regular"];
 const list=await window.queryLocalFonts();
 const extra=names.map(n=>list.find(t=>t.postscriptName===n)).filter(Boolean);
 const fonts=TypeRFonts.BUILTIN.filter(f=>only?f.postScriptName===only:!f.italic).map(f=>[f.family,f.postScriptName,f.style]).concat((only?[]:extra).map(f=>[f.family,f.postscriptName,f.style]));
 const texts=["SI JE","I JUST","I","BAM","VOICI","LI","ICI","IL","IL FAIT","lire","fifififi","fluff","fi","ffi","fl","ffl","of fice","fixe","I AM I","Il le dit !","AVOIR","Où ?","Azerty","Été","Saku.","B. ZAP","Ah... I", "C'EST ÇA","A W A Y","VRAIMENT ?"];
 const styles=[{}, {ligature:false}, {contextualLigatures:false}, {tracking:30}, {tracking:-40,ligature:false}, {tracking:110,contextualLigatures:false}, {tracking:-90,contextualLigatures:false,ligature:false}, {syntheticItalic:true}, {syntheticBold:true},{fontCaps:"smallCaps"},{horizontalScale:85,verticalScale:135,tracking:84}];
 await TypeRFonts.ready(fonts.map(f=>f[1]));
 for(let i=0;i<60;i++){
   let pending=false;
   for(const [,name]of fonts)for(const opt of styles){
     const variant=TypeRFonts.variantOf(TypeRFonts.get(name),opt.ligature!==false,opt.contextualLigatures!==false,!!(opt.tracking||opt.syntheticBold));
     if((name==="AvenirNext-Regular"||name==="HiraMinProN-W3")&&opt.tracking===30&&!variant?.endsWith("-liga"))pending=true;
   }
   await document.fonts.ready;await new Promise(r=>setTimeout(r,70));
   if(!pending&&i>=3)break;
   if(i===59)throw Error("Alternate face didn't finish loading");
 }
 const doc=ops.newDocument({name:"Dialogues",width:1600,height:2100,resolution:72,background:"#ffffff"});
 const results=[];
 const sample=ops.newText(200,640,"A");
 for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
   const rec={pos:[fontName,fontPostScriptName,text],metrics:[]};
   for(const patch of styles)for(const size of [10,13,24,31.76,38,49,89]){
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
async function run(target,args){
  const work=workspace();let app;
  try{
    app=target==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(target,work.profile);
    const rows=await app.evaluate(measure,args,60000);
    assert.deepEqual(app.problems,[]);
    return rows;
  }finally{if(app)await app.close();work.remove();}
}
(async()=>{
  const results=[],differences=[];
  for(const only of [null,"WildjessItalic","WildjessBoldItalic"]){
    const args=only;
    const a=await run("electron",args),b=await run("rust",args);
    assert.deepEqual(a.map(s=>s.pos),b.map(s=>s.pos));
    let count=0,max=0,mismatches=0;
    for(const [k,line]of a.entries()){
      assert.equal(line.metrics.length,b[k].metrics.length);
      for(const [i,row]of line.metrics.entries()){
        const delta=row.map((v,j)=>v-b[k].metrics[i][j]);
        const err=Math.max(...delta.map(Math.abs));
        count++;max=Math.max(max,err);
        if(err>.001){
          mismatches++;
          differences.push({font:line.pos[1],text:line.pos[2],style:Math.floor(i/7),size:row[0],err,delta});
        }
      }
    }
    assert.ok(count>=2310);
    const result={only,count,max,mismatches};
    console.log(JSON.stringify(result));
    results.push(result);
  }
  if(process.env.TYPER_TEXT_REPORT)require("node:fs").writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify({results,differences},null,2));
  assert.equal(differences.length,0,JSON.stringify(differences.slice(0,3)));
})().catch(err=>{console.error(err);process.exitCode=1;});
