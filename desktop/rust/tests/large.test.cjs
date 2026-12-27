"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {sample}=require("./psd-fixture.cjs");
test("Read files and worker Blobs over WebKit's single-read limit",{skip:!process.env.TYPER_LARGE_TESTS},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.profile,"Padded.psd");
  sample(file,{w:97,h:233});
  const size=101*1024*1024+57;
  const fd=fs.openSync(file,"r+");
  try{
    for(let i=1;i<=6;i++)fs.writeSync(fd,Buffer.from([i,0,254,i+10]),0,4,i*16*1024*1024-2);
    fs.writeSync(fd,Buffer.from("fin"),0,3,size-3);
  }finally{fs.closeSync(fd);}
  await app.pick(file);
  await t.test("File parts, repeated reads, large slices and structured clone",async()=>{
    assert.equal(await app.evaluate(async size=>{
      const [handle]=await showOpenFilePicker();
      const f=await handle.getFile();
      window.largePsd=f;
      const check=(data,offset)=>{
        if(data.length!==size-offset||data.at(-1)!==110)throw Error("Truncated or shifted bytes");
        for(let i=1;i<=6;i++){
          const start=i*16*1024*1024-2-offset;
          if(data[start]!==i||data[start+2]!==254||data[start+3]!==i+10)throw Error("Part "+i);
          data[start]=244;
        }
      };
      check(new Uint8Array(await f.arrayBuffer()),0);
      check(new Uint8Array(await f.slice(1048576).arrayBuffer()),1048576);
      const again=structuredClone(f);
      check(new Uint8Array(await again.arrayBuffer()),0);
      if(again.bytes)check(await again.bytes(),0);
      return again.name;
    },size,60000),"Padded.psd");
  });
  await t.test("chapter fallback reads a PSD composite after transfer to a worker",async()=>{
    const result=await app.evaluate(async()=>{
      const worker=new Worker("flow-worker.js");
      try{
        await new Promise((ok,no)=>{worker.onmessage=({data})=>data.ready&&ok();worker.onerror=e=>no(Error(e.message));});
        const made=await new Promise((ok,no)=>{
          worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data);
          worker.postMessage({id:1,ask:"reading",file:window.largePsd,longest:300});
        });
        made.bitmap.close();return [made.width,made.height];
      }finally{worker.terminate();delete window.largePsd;}
    },null,60000);
    assert.deepEqual(result,[97,233]);
  });
  await t.test("a multibyte character can straddle two chunks",async()=>{
    const text=await app.evaluate(async()=>{
      const zone=16*1024*1024;
      const parts=[];
      for(let i=0;i<7;i++)parts.push(new Uint8Array(i?zone-4:zone-2),"🌸");
      parts.push("fin");
      const content=await new Blob(parts).text();
      return [content.split("🌸").length-1,content.endsWith("🌸fin"),content.includes("\uFFFD")];
    },null,60000);
    assert.deepEqual(text,[7,true,false]);
  });
  assert.deepEqual(app.problems,[]);
});
