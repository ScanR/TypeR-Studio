"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Preloaded stores still collect interrupted saves in an otherwise empty workspace",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const inspect=async(write=false)=>{
    const db=await new Promise((ok,no)=>{
      const r=indexedDB.open("typer-web-documents",2);
      r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
    });
    try{
      return await new Promise((ok,no)=>{
        const tx=db.transaction(["documents","pixels","packages"],write?"readwrite":"readonly");
        if(write){
          tx.objectStore("pixels").put({key:["interrupted",1],data:new Uint8Array(81920)});
          tx.objectStore("packages").put({key:"lost",files:[]});
        }
        const counts=["documents","pixels","packages"].map(k=>tx.objectStore(k).count());
        tx.oncomplete=()=>ok(counts.map(r=>r.result));
        tx.onerror=tx.onabort=()=>no(tx.error);
      });
    }finally{db.close();}
  };
  assert.deepEqual(await app.evaluate(inspect,false),[0,0,0]);
  assert.deepEqual(await app.evaluate(inspect,true),[0,1,1]);
  await app.reload();
  assert.deepEqual(await app.evaluate(inspect,false),[0,0,0]);
  assert.equal(await app.evaluate(()=>TypeRFonts.installedListed()),true);
  assert.deepEqual(app.problems,[]);
});
