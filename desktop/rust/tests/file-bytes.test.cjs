"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {archive}=require("./zip-fixture.cjs");
const {rar5}=require("./rar-fixture.cjs");
const digest=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");

test("Page buffers belong to the first reader, even when the file is in a chapter",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const data=Buffer.alloc(3*1024*1024+151,255);
  crypto.randomFillSync(data,155,300123);
  data.fill(0,512*1024,1024*1024+129);
  data.fill(13,1024*1024+129,1024*1024+150);
  data.fill(69,data.length-93);
  const name="écriture 章.psd",entries=[{name,data}];
  for(const [kind,bytes] of [["psd",data],["zip",archive(entries).bytes],["rar",rar5(entries)]]){
    await t.test(kind,async()=>{
      const file=path.join(work.dir,kind==="psd"?name:"pages."+kind);
      fs.writeFileSync(file,bytes);
      await app.pick(file);
      const result=await app.evaluate(async kind=>{
        const [handle]=await showOpenFilePicker();
        const page=kind==="psd"?handle:(await TypeRChapterArchive.open(
          await TypeRDesktop.openSource(handle),handle,/\.psd$/
        )).entries[0].handle;
        const f=await page.getFile();
        const hex=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
        const [one,two]=await Promise.all([f.arrayBuffer(),f.arrayBuffer()]);
        const moved=structuredClone(one,{transfer:[one]});
        const hashes=[await hex(moved)];
        new Uint8Array(moved).fill(0);
        const again=await page.getFile();
        for(const buffer of [two,await f.arrayBuffer(),await structuredClone(f).arrayBuffer(),await again.arrayBuffer()]){
          hashes.push(await hex(buffer));
        }
        window.oldPage={page,f};
        return {hashes,detached:one.byteLength===0,fast:Object.hasOwn(f,"arrayBuffer"),
          file:f instanceof File,name:f.name,size:f.size,slice:await hex(await f.slice(42,1234567).arrayBuffer())};
      },kind);
      assert.deepEqual(result,{hashes:Array(5).fill(digest(data)),detached:true,fast:true,file:true,
        name,size:data.length,slice:digest(data.subarray(42,1234567))});
      fs.appendFileSync(file,"changed");
      assert.deepEqual(await app.evaluate(async()=>{
        const {page,f}=window.oldPage;
        const before=(await f.arrayBuffer()).byteLength;
        try{return [before,(await page.getFile()).size];}
        catch(error){return [before,error.name];}
      }),[data.length,kind==="psd"?data.length+7:"NotReadableError"]);
    });
  }
  assert.deepEqual(app.problems,[]);
});

test("Large reads give each consumer an immutable snapshot across block boundaries",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"large.psd");
  const block=4*1024*1024;
  for(const size of [block,block+1,2*block,3*block+777,8*block+7,16*block+113]){
    if(size>=8*block&&!process.env.TYPER_LARGE_TESTS)continue;
    await t.test(String(size),async()=>{
      const bytes=Buffer.alloc(size);
      for(let i=0;i<bytes.length;i+=65536){
        const len=Math.min(65536,bytes.length-i);
        bytes.fill((11+i/65536)%253,i,i+len);
        bytes[i]=133;bytes[i+len-1]=188;
      }
      fs.writeFileSync(file,bytes);
      await app.pick(file);
      const old=digest(bytes);
      const value=await app.evaluate(async linux=>{
        const [handle]=await showOpenFilePicker();
        window.largeFile=handle;
        if(linux){
          const {about,bytes}=await __typerTestCall("fs/open",{key:handle.key});
          const block=4*1024*1024;
          if(bytes.byteLength!==(about.size<=block?about.size:0))throw Error("Oversized inline response");
        }
        const f=await handle.getFile(),again=await handle.getFile();
        window.immutable=f;
        const hex=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
        const a=await f.arrayBuffer(),moved=structuredClone(a,{transfer:[a]});
        const read=await hex(moved);
        new Uint8Array(moved).fill(0);
        const copy=await hex(await structuredClone(again).arrayBuffer());
        return [read,copy,a.byteLength,again.size,f===again,Object.hasOwn(f,"arrayBuffer")];
      },process.platform==="linux",60000);
      assert.deepEqual(value,[old,old,0,size,true,size<=64*1024*1024]);
      fs.writeFileSync(file,"changed");
      assert.deepEqual(await app.evaluate(async()=>{
        const f=await largeFile.getFile();
        return [await f.text(),immutable.size,...new Uint8Array(await immutable.slice(-2).arrayBuffer())];
      }),["changed",size,bytes[size-2],188]);
    });
  }
  assert.deepEqual(app.problems,[]);
});

test("Editor byte reads skip File copies and stay bound to the inspected revision",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const block=4*1024*1024;
  for(const [suffix,size]of [["atn",0],["zip",8193],["psd",2*block+19],["psb",16*block+55]]){
    if(size>16*block&&!process.env.TYPER_LARGE_TESTS)continue;
    await t.test(suffix,async()=>{
      const file=path.join(work.dir,"lecture 章."+suffix);
      const data=Buffer.alloc(size);
      for(let i=0;i<data.length;i+=65536){
        const len=Math.min(65536,size-i);
        data.fill((i/65536)%253,i,i+len);
        data[i]=123;data[i+len-1]=222;
      }
      fs.writeFileSync(file,data);
      await app.pick(file);
      const hash=digest(data);
      const got=await app.evaluate(async()=>{
        const [handle]=await showOpenFilePicker();
        const source=await TypeRDesktop.openSource(handle);
        if(!source.metadataOnly||!source.arrayBuffer)throw Error("No descriptor");
        window.inspected=source;
        const old=window.File;
        let allocations=0;
        window.File=class extends old{constructor(...a){super(...a);allocations++;}};
        const hex=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
        try{
          const a=await source.arrayBuffer();
          const moved=structuredClone(a,{transfer:[a]});
          const h=await hex(moved);
          new Uint8Array(moved).fill(0);
          const again=await hex(await source.arrayBuffer());
          let range=null;
          if(source.slice){
            range=await hex(await source.slice(3,source.size-4).arrayBuffer());
            const empty=await source.slice(5,5).arrayBuffer();
            if(empty.byteLength!==0)throw Error("Nonempty slice");
          }
          return {h,again,range,allocations,detached:!a.byteLength};
        }finally{window.File=old;}
      },null,60000);
      assert.deepEqual(got,{h:hash,again:hash,range:/^ps/.test(suffix)?digest(data.subarray(3,size-4)):null,
        allocations:0,detached:true});
      fs.writeFileSync(file,"changed");
      assert.deepEqual(await app.evaluate(async()=>{
        const reason=p=>p.then(()=>"accepted",e=>e.name);
        return [await reason(inspected.arrayBuffer()),inspected.slice?
          await reason(inspected.slice(14,1000).arrayBuffer()):null];
      }),["NotReadableError",/^ps/.test(suffix)?"NotReadableError":null]);
    });
  }
  assert.deepEqual(app.problems,[]);
});
