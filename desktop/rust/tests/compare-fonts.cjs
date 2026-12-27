"use strict";
// Compare native font discovery and data access using the same machine's
// activated collection. Keep local face names and paths out of reports.
const assert=require("node:assert/strict");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
async function inspect(){
  window.testInventory=await window.queryLocalFonts();
  return testInventory.map(o=>[o.postscriptName,o.family,o.style,o.fullName]);
}
async function check({names}){
  const wanted=new Set(names);
  const out=[];
  for(const font of testInventory){
    if(!wanted.has(font.postscriptName))continue;
    try{
      const data=await (await font.blob()).arrayBuffer();
      const f=new DataView(data),n=f.getUint16(4);
      if(!n||n>256||12+n*16>data.byteLength)throw Error("Invalid SFNT");
      const digests=[];
      for(let i=0;i<n;i++){
        const at=12+16*i,start=f.getUint32(at+8),length=f.getUint32(at+12);
        const tag=String.fromCharCode(...new Uint8Array(data,at,4));
        if(start+length>data.byteLength)throw Error("Font table extends past the file");
        if(["CFF ","CFF2","glyf","hmtx","loca","cmap","vmtx","fvar","GSUB","GPOS","kern"].includes(tag)){
          const value=await crypto.subtle.digest("SHA-256",new Uint8Array(data,start,length));
          digests.push([tag,Array.from(new Uint8Array(value),x=>x.toString(16).padStart(2,"0")).join("")]);
        }
      }
      out.push([font.postscriptName,digests.sort((x,y)=>x[0]<y[0]?-1:1)]);
    }catch(error){out.push([font.postscriptName,null]);}
  }
  return out;
}
async function read(name,input){
  const work=workspace(),origin=name==="electron";
  let app;
  try{
    app=origin||process.env.TYPER_BENCH_RELEASE?await start(name,work.profile):await launch(work);
    const list=await app.evaluate(inspect);
    const rows=new Map();
    const names=input||(process.env.TYPER_LARGE_TESTS?list.map(r=>r[0]):
      list.map(r=>r[0]).filter(n=>/^(HiraginoSans-W3|HiraMinProN-W3|PingFangSC-Regular|STSongti-SC-Regular|ArialMT|Helvetica|Arial-Black|Menlo-Regular|Skia-Regular_Black|KefaIII-Bold)$/.test(n)));
    for(let i=0;i<names.length;i+=8){
      for(const [ps,hash]of await app.evaluate(check,{names:names.slice(i,i+8)},90000))rows.set(ps,hash);
    }
    assert.deepEqual(app.problems,[]);
    return {list:new Map(list.map(row=>[row[0],row.slice(1)])),rows};
  }finally{if(app)await app.close();work.remove();}
}
(async()=>{
  const base=await read("electron"),rust=await read("rust",[...base.rows.keys()]);
  const missing=[],different=[],bad=[],unreadable=[];
  for(const [ps,meta]of base.list){
    if(!rust.list.has(ps))missing.push(ps);
    else if(JSON.stringify(rust.list.get(ps))!==JSON.stringify(meta))different.push(ps);
  }
  let same=0,unavailable=0,compared=0;
  for(const [ps,a]of base.rows){
    const b=rust.rows.get(ps);
    if(!a){unavailable++;continue;}
    if(!b){unreadable.push(ps);continue;}
    const mismatch=[];
    const values=new Map(b);
    for(const [tag,hash]of a){
      if(values.get(tag)!==hash)mismatch.push(tag);else compared++;
    }
    if(!mismatch.length)same++;else bad.push([ps,mismatch]);
  }
  const metrics={electron:base.list.size,rust:rust.list.size,missing:missing.length,different:different.length,read:base.rows.size,
    unreadable:unreadable.length,unavailable,matching:same,tables:compared,changedTables:bad.length};
  console.log(JSON.stringify(metrics));
  assert.equal(metrics.missing,0);
  assert.equal(metrics.unreadable,0);
  assert.equal(metrics.different,0);
  assert.equal(metrics.changedTables,0);
  assert.ok(metrics.matching>0);
})().catch(err=>{console.error(err);process.exitCode=1;});
