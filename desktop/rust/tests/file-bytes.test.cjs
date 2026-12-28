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
