"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
const {rar4,rar5}=require("./rar-fixture.cjs");
const {archive}=require("./zip-fixture.cjs");

test("Consecutive chapter reads revalidate names, offsets, checksums and the file identity",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const [kind,pack] of [["zip",rows=>archive(rows).bytes],["rar4",rar4],["rar5",rar5]])await t.test(kind,async()=>{
    const file=path.join(work.dir,"chapitre."+(kind==="zip"?"zip":"rar"));
    const steps=[63,0,42,1,16,30,61,23,2,7];
    const names=Array.from({length:64},(_,i)=>"章/"+String(i).padStart(3,"0")+".psd");
    const rows=names.map((name,i)=>({name,data:Buffer.from("page "+i+" • Été"),descriptor:i%3===0,store:i%2===0}));
    const original=pack(rows),replacement=pack(rows.slice().reverse());
    assert.equal(original.length,replacement.length);
    const install=bytes=>{
      fs.writeFileSync(file+".next",bytes);
      fs.utimesSync(file+".next",1700000000,1700000000);
      fs.renameSync(file+".next",file);
    };
    const grant=async()=>{
      await app.pick(file);
      await app.evaluate(async format=>{
        const [handle]=await showOpenFilePicker();
        const key=handle.key;
        const {stamp}=await __typerTestCall("fs/stat",{key});
        window.currentPage=name=>__typerTestCall("zip/read",{key,stamp,member:name,format})
          .then(data=>new TextDecoder().decode(data),error=>error.name);
      },kind==="zip"?"zip":"rar");
    };
    const read=items=>app.evaluate(async names=>Promise.all(names.map(n=>currentPage(n))),items.map(i=>names[i]));
    install(original);
    await grant();
    assert.deepEqual(await read([0]),[rows[0].data.toString()]);
    assert.deepEqual(await read(steps),steps.map(i=>rows[i].data.toString()));
    install(replacement);
    assert.deepEqual(await read([42,0]),["NotReadableError","NotReadableError"]);
    await grant();
    assert.deepEqual(await read(steps),steps.map(i=>rows[i].data.toString()));
    const damaged=Buffer.from(replacement),offset=damaged.indexOf(rows[42].data);
    assert.ok(offset>0);
    damaged[offset]^=1;
    install(damaged);
    await grant();
    assert.deepEqual(await read([2]),[rows[2].data.toString()]);
    assert.deepEqual(await read([42,7]),["DataError",rows[7].data.toString()]);
    fs.unlinkSync(file);
    assert.deepEqual(await read([63]),["NotFoundError"]);
  });
  assert.deepEqual(app.problems,[]);
});
