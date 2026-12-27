"use strict";
// Compare first measurement and the redraw after OpenType "vert" has
// loaded. Use one italic per process on the reference side. Older releases
// reuse the first variant they load for every face in that CSS family.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
async function measure({only,late}={}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const texts=["C'EST ÇA ?!","TOI !","QUOI 12","240 Y","… … – !!","ABC-P","Un été","AV","A O","W T","GÉNIAL…","(Que ?)","13,05","うわっ！！","「海と雪」","斬る","待って……","Sakuは12歳。","世界!?","下一回","今、ここに。","横浜\n神戸","一　十","（誰）","ＡＢＥ","あさ 42！","見… …事。","月…!?…」「","音—夢—音…","昨日11点"];
  const fonts=TypeRFonts.BUILTIN.filter(f=>!only||(only==="regular"?!f.italic:f.postScriptName===only)).map(f=>[f.family,f.postScriptName,f.style]);
  const have=await window.queryLocalFonts();
  for(const ps of ["ArialMT","PingFangSC-Regular","HiraginoSans-W3","SongtiSC-Regular","HiraMinProN-W3","HiraginoSans-W6","PingFangSC-Semibold"]){
    const font=have.find(f=>f.postscriptName===ps);
    if(font&&(!only||only==="regular"||only==="fonts"))fonts.push([font.family,font.postscriptName,font.style]);
  }
  await TypeRFonts.ready([...fonts.map(f=>f[1]),"HiraginoSans-W6","PingFangSC-Semibold","HiraginoSans-W3","PingFangSC-Regular"]);
  if(late){
    for(const [,ps] of fonts){
      const f=TypeRFonts.get(ps);
      for(let i=0;i<60&&!TypeRFonts.verticalOf(f);i++)await new Promise(requestAnimationFrame);
    }
  }
  await document.fonts.ready;
  const doc=ops.newDocument({name:"Vertical",width:1600,height:2100,resolution:72,background:"#ffffff"});
  const results=[];
  const base=ops.newText(200,640,"A");
  for(const [fontName,fontPostScriptName,fontStyleName]of fonts)for(const text of texts){
    const sample={pos:[fontName,fontPostScriptName,text],metrics:[]};
    for(const direction of ["normal","rotated","cross"])for(const size of [13,24,49,89,13.21,29.338,81.89]){
      const layer=structuredClone(base);
      const lt=layer.params.layerText;
      lt.textKey=text;lt.textStyleRange[0].to=text.length+1;lt.paragraphStyleRange[0].to=text.length+1;
      const style=lt.textStyleRange[0].textStyle;
      Object.assign(style,{size,impliedFontSize:size,fontName,fontPostScriptName,fontStyleName,
        textLanguage:/[\p{Script=Han}\p{Script=Hiragana}]/u.test(text)?"japaneseLanguage":"standardFrenchLanguage",baselineDirection:direction});
      lt.textShape=[{orientation:"vertical",textType:"point"}];
      const {relative}=PS.layoutLayer(layer,doc);
      const m=relative.lines[0].m;
      sample.metrics.push([size,m.advance,m.inkLeft,m.inkRight,m.ascent,m.descent,relative.lines[0].baseline,m.placed.length,relative.lines.length]);
    }
    results.push(sample);
  }
  ops.closeDoc(doc);
  return results;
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
  for(const [only,late]of [[null,false],["regular",true],["WildjessItalic",true],["WildjessBoldItalic",true]]){
    const args={only,late};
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
          differences.push({font:line.pos[1],text:line.pos[2],late,direction:Math.floor(i/7),size:row[0],err,delta});
        }
      }
    }
    const result={only,late,count,max,mismatches};
    console.log(JSON.stringify(result));
    results.push(result);
  }
  if(process.env.TYPER_TEXT_REPORT)require("node:fs").writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify({results,differences},null,2));
  assert.equal(differences.length,0,JSON.stringify(differences.slice(0,3)));
})().catch(err=>{console.error(err);process.exitCode=1;});
