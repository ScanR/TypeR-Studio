"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
const {render,compare}=require("./glyph-fixture.cjs");
const systems=["PingFangSC-Regular","HiraginoSans-W3","HiraMinProN-W3","HiraginoSans-W6"];
const examples=["「海と雪」","斬る","待って……","Sakuは12歳。","世界!?","月…!?…」「","今、ここに。","横浜の空","（誰）","ＡＢＥ","あさ 42！","見… …事。","音—夢—音…","昨日11点"];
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
    const out=[];
    for(const font of fonts)for(const size of [24,49])for(const [i,text]of examples.entries()){
      const style={textLanguage:"japaneseLanguage",baselineDirection:"normal"};
      const args={font,text,style,size,mode:"Smooth",stroke:i%2?1.5:0,vertical:true};
      const value=await app.evaluate(render,args);
      out.push({font:font[1],size,text,value});
    }
    assert.deepEqual(app.problems,[]);
    return out;
  }finally{if(app)await app.close();work.remove();}
}
(async()=>{
  const base=await read("electron"),rust=await read("rust");
  const rows=base.map(({font,size,text,value},i)=>({font,size,text,used:rust[i].value.used,attempted:rust[i].value.attempted,...compare(value,rust[i].value)}));
  for(const name of new Set(rows.map(r=>r.font))){
    const items=rows.filter(r=>r.font===name);
    const stats=k=>[items.reduce((s,r)=>s+Math.abs(r[k]),0)/items.length,Math.max(...items.map(r=>Math.abs(r[k])))].map(n=>n.toFixed(3)).join("/");
    console.log(name,items.filter(r=>r.used).length,items.length,"mean",stats("mean"),"box",stats("box"),"ink",stats("ink"),"anchor",stats("position"));
  }
  if(process.env.TYPER_TEXT_REPORT)fs.writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify(rows,null,2));
  assert.ok(rows.length>=84);
  for(const row of rows){
    assert.ok(row.used>0&&row.pixels>20&&row.position<.001&&row.box<=1,JSON.stringify(row));
    assert.ok(row.mean<1.8&&Math.abs(row.ink)<.65,JSON.stringify(row));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
