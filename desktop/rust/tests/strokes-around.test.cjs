"use strict";
// Any number of strokes around a stroke: drawn in order, written to a PSD and read back by the
// native text reader, which must agree with the web one.
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");

const COLOURS=[[255,0,0],[0,0,255],[0,160,0],[255,0,255],[0,200,255]];
async function draw({colours}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const doc=ops.newDocument({name:"Strokes",width:500,height:300,resolution:72,background:"#ffffff"});
  const layer=ops.newText(250,200,"I");
  ops.setTextStyle([layer.id],{size:160});
  const rings=colours.slice(1).map(([r,g,b])=>({size:6,color:{r,g,b}}));
  const [r,g,b]=colours[0];
  ops.setTextStroke([layer.id],PS.withAround({enabled:true,size:6,position:"outer",opacity:100,color:{r,g,b}},rings));
  const canvas=PS.newCanvas(500,300);
  PS.paintDoc(doc,canvas.getContext("2d"));
  const row=canvas.getContext("2d").getImageData(0,150,500,1).data,seen=[];
  for(let x=0;x<500;x++){
    const at=colours.findIndex(c=>c.every((v,i)=>Math.abs(v-row[4*x+i])<12));
    if(at<0)continue;
    if(seen.at(-1)?.[0]===at)seen.at(-1)[1]++;else seen.push([at,1]);
    if(!at)break;
  }
  const bytes=new Uint8Array(await TypeRPSD.write(doc));
  let psd="";
  for(let i=0;i<bytes.length;i+=8192)psd+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {seen,psd:btoa(psd),stroke:JSON.parse(JSON.stringify(PS.app.doc.state.layers.at(-1).stroke))};
}
async function read(){
  const [handle]=await showOpenFilePicker(),file=await handle.getFile();
  const native=await TypeRDesktop.psdMetadata(handle,true);
  const web=await TypeRPSD.read(await file.arrayBuffer(),file.name);
  return JSON.parse(JSON.stringify({native:native?.layers?.at(-1).stroke,web:web.layers.at(-1).stroke}));
}
test("Five strokes are drawn, written and read back",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const page=await app.evaluate(draw,{colours:COLOURS});
  assert.deepEqual(page.seen.map(([at])=>at),[4,3,2,1,0]);
  for(const [at,width] of page.seen)if(at)assert.ok(Math.abs(width-6)<=2,`stroke ${at+1}: ${width} px`);
  assert.equal(page.stroke.more.length,3);
  const target=path.join(work.dir,"strokes.psd");
  fs.writeFileSync(target,Buffer.from(page.psd,"base64"));
  await app.pick(target);
  const result=await app.evaluate(read,{});
  assert.deepEqual(result.native,page.stroke);
  assert.deepEqual(result.web,page.stroke);
  assert.deepEqual(app.problems,[]);
});
