"use strict";
// Smart Filters store the unfiltered pixels of the smart object. A literal
// immediately before every repeated pair used to overrun the row buffer.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const source=fs.readFileSync(path.resolve(__dirname,"../web/psd.js"),"utf8");
const pack=Function(source.slice(source.indexOf("  const packBits ="),source.indexOf("  const filterCacheOf ="))+"\nreturn packBits;")();
function unpack(bytes){
  const out=[];
  for(let i=0;i<bytes.length;){
    const tag=bytes[i++];
    if(tag<128){
      assert.ok(i+tag+1<=bytes.length);
      out.push(...bytes.subarray(i,i+tag+1));
      i+=tag+1;
    }else if(tag>128){
      assert.ok(i<bytes.length);
      const value=bytes[i++];
      for(let j=0;j<257-tag;j++)out.push(value);
    }
  }
  return Uint8Array.from(out);
}
for(const width of [1,2,3,7,11,15,16,17,33,126,127,128,129,130,255,256,1024,1800,2400,300000]){
  for(const sample of [i=>i%3?255:0,i=>i,i=>i>>7,()=>255,i=>((i&31)<3?34:i>>1),i=>(i%127)?i:0]){
    const data=Uint8Array.from({length:width},(_,i)=>sample(i));
    assert.deepEqual(unpack(pack(data)),data);
  }
}
console.log("Smart Filter data survives all 120 PackBits row patterns.");
