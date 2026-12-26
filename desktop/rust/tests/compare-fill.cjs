// cargo build -p typer-engine --example fill
// node -r ./tests/compare-fill.cjs ../scripts/test-screentone.js
"use strict";
const assert=require("node:assert/strict");
const {spawnSync}=require("node:child_process");
const path=require("node:path");
global.self=global;
require("../../../web/inpaint.js");
const original=TypeRInpaint.inpaint;
let images=0,bytes=0;
TypeRInpaint.inpaint=(args,options={})=>{
  const {width:w,height:h,data,mask,source}=args;
  const input=Buffer.concat([data,mask,source].map(a=>Buffer.from(a.buffer,a.byteOffset,a.byteLength)));
  const expected=original(args,options);
  const target=process.env.CARGO_TARGET_DIR||path.join(__dirname,"../target");
  const shot=spawnSync(path.join(target,"debug/examples/fill"),[w,h,options.adapt!==false,!!options.mirror,options.tone!==false].map(String),{input,maxBuffer:32*1024*1024});
  assert.equal(shot.status,0,String(shot.error||shot.stderr));
  assert.equal(shot.stdout.length,expected.length);
  const out=new Uint8ClampedArray(shot.stdout.buffer,shot.stdout.byteOffset,shot.stdout.length);
  const i=expected.findIndex((v,i)=>out[i]!==v);
  ++images;
  bytes+=out.length;
  if(i>=0){
    const count=expected.reduce((n,v,i)=>n+(v!==out[i]),0);
    const max=expected.reduce((m,v,i)=>Math.max(m,Math.abs(v-out[i])),0);
    assert.fail(JSON.stringify({images,i,count,max,x:(i>>2)%w,y:Math.floor((i>>2)/w),native:out[i],reference:expected[i]}));
  }
  return out;
};
process.once("exit",()=>console.log("Compared",images,"fills,",bytes,"RGBA bytes"));
