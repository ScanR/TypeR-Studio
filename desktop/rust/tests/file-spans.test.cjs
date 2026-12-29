"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path");
const source=fs.readFileSync(path.resolve(__dirname,"../bridge/spans.js"),"utf8");
const expand=Function('"use strict";\n'+source+"\nreturn expandFile;")();
const size=256*1024;
function packed(data,spans,length=size){
  const body=Buffer.alloc(data.length+9*spans.length+8);
  body.set(data);
  let p=data.length;
  for(const [at,n,value] of spans){
    p=body.writeUInt32LE(at,p);
    p=body.writeUInt32LE(n,p);
    p=body.writeUInt8(value,p);
  }
  p=body.writeUInt32LE(spans.length,p);
  body.writeUInt32LE(length,p);
  return body;
}

test("Flat file ranges expand into the right part of a larger transfer",()=>{
  const paper=packed([1,2,3,4],[[1,32,8],[33,1,0],[36,size-37,255]]);
  const expected=new Uint8Array(size);
  expected.fill(8,1,33);
  expected.fill(255,36,size-1);
  expected[0]=1;expected[34]=2;expected[35]=3;expected[size-1]=4;
  assert.deepEqual(expand(paper),expected);
  const buffer=new Uint8Array(size+2);
  buffer[0]=42;buffer[size+1]=18;
  const target=buffer.subarray(1,-1);
  assert.equal(expand(paper,target),target);
  assert.deepEqual(target,expected);
  assert.equal(buffer[0],42);
  assert.equal(buffer[size+1],18);
});

test("Truncated, overlapping and oversized file ranges reject the read",()=>{
  const valid=packed([],[[0,size,0]]);
  const count=Buffer.from(valid);
  count.writeUInt32LE(65537,9);
  const reject={name:"NotReadableError"};
  for(const bytes of [
    valid.subarray(1),valid.subarray(0,-1),count,
    packed([],[[0,0,45]]),packed([],[[0,size+1,0]]),
    packed([],[[0,size-1,0]]),packed([],[[1,size-1,0]]),
    packed([],[[0,3,2],[2,size-2,12]]),
    packed([],[[0,size,0]],0xffffffff),
    packed([1,2,3,4,5,6,7,8,9,10],[]),
    packed([1],[[0,size,255]])
  ])assert.throws(()=>expand(bytes),reject);
  assert.throws(()=>expand(valid,new Uint8Array(size-1)),reject);
});
