"use strict";
const fs=require("node:fs"),path=require("node:path"),{execFileSync}=require("node:child_process");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {rar4,rar5,rarTools,stored,pictures,compressed}=require("./rar-fixture.cjs");
// Fixtures contain only the generated pages from rar-fixture.cjs and
// the four repeated ink strings below. RAR 7.23 wrote each with a
// comment and quick-open index. Use them on hosts without the CLI.
const fixture=(file,key)=>fs.writeFileSync(file,Buffer.from(require("./rar-compressed.json")[key],"base64"));
const digest=bytes=>require("node:crypto").createHash("sha256").update(bytes).digest("hex");
async function independent(app,file,entries){
  await app.pick(file);
  const output=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    const f=await handle.getFile();
    // A copy without a native handle takes the web libarchive path.
    const book=await TypeRChapterArchive.open(f,null,/./);
    return Promise.all(book.entries.map(async entry=>{
      const file=await entry.handle.getFile();
      const hash=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
      return [entry.handle.path,[...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("")];
    }));
  });
  assert.deepEqual(output.sort(),entries.map(row=>[row.name,digest(row.data)]).sort());
}
async function book(app,file){
  await app.pick(file);
  return app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    const meta=await TypeRDesktop.openSource(handle);
    if(!meta.metadataOnly)throw Error("Read whole RAR");
    const full=handle.getFile.bind(handle);
    handle.getFile=()=>{throw Error("Unexpected full RAR read");};
    const chapter=await TypeRChapterArchive.open(meta,handle,/\.(png|ps[db])$/i);
    handle.getFile=full;
    window.rarBook=chapter;
    return chapter.entries.map(e=>e.file.name).sort();
  });
}
function verify(file,original,extra=[]){
  if(!rarTools)return;
  execFileSync("unrar",["t","-idq",file]);
  for(const {name,data}of [...original,...extra]){
    const got=execFileSync("unrar",["p","-inul",file,name],{maxBuffer:24*1024*1024});
    assert.deepEqual(got,data,name);
  }
}
test("RAR chapters in the editor",async t=>{
  const work=workspace(),entries=pictures(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"chapitre 章.rar");
  for(const mode of ["store5","store4","normal","solid"]){
    await t.test("Read, add two PSDs and overwrite one in "+mode,async()=>{
      fs.rmSync(file,{force:true});
      if(mode==="store5"||mode==="store4")fs.writeFileSync(file,mode==="store5"?rar5(entries):rar4(entries));
      else if(rarTools)compressed(work.dir,file,entries,mode==="solid");
      else fixture(file,mode);
      assert.deepEqual(await book(app,file),["10.png","2.png"]);
      const saved=await app.evaluate(async()=>{
        const {archive:a,entries}=window.rarBook;
        const p=entries.find(x=>x.file.name==="2.png").handle;
        const q=entries.find(x=>x.file.name==="10.png").handle;
        const original=await p.getFile();
        const [left,right]=await Promise.all([a.save(p,"2.psd",new Blob(["first"])),a.save(q,"10.psd",new Blob(["second"]))]);
        const over=await a.save(left,"2.psd",new Blob(["third"]));
        return [original.size,await(await left.getFile()).text(),await(await right.getFile()).text(),await(await over.getFile()).text()];
      });
      assert.deepEqual(saved,[entries[1].data.length,"third","second","third"]);
      assert.deepEqual(await book(app,file),["10.png","10.psd","2.png","2.psd"]);
      verify(file,entries,[{name:"pages/2.psd",data:Buffer.from("third")},{name:"pages/10.psd",data:Buffer.from("second")}]);
      if(mode==="store5"){
        const bytes=fs.readFileSync(file);
        assert.ok(bytes.includes("TypeR 5"));for(const row of entries)assert.ok(bytes.includes(stored(row.name,row.data)));
      }
      await independent(app,file,[...entries,{name:"pages/2.psd",data:Buffer.from("third")},{name:"pages/10.psd",data:Buffer.from("second")}]);
      if(rarTools&&!mode.startsWith("store"))assert.match(execFileSync("unrar",["l",file],{encoding:"utf8"}),/Keep this TypeR comment/);
    });
  }
  await t.test("Changing a PSD inside a dependent solid stream preserves each following member",async()=>{
    fs.rmSync(file,{force:true});
    const psd=[1,2,3,4].map(n=>({name:"pages/0"+n+".psd",data:Buffer.from(("Ink "+n+" · ").repeat(7000))}));
    if(rarTools)compressed(work.dir,file,[...entries,...psd],true);
    else fixture(file,"chain");
    await book(app,file);
    assert.deepEqual(await app.evaluate(async()=>{
      const {archive:a,entries}=rarBook;
      const left=entries.find(e=>e.file.name==="01.psd").handle;
      const saved=await a.save(left,"01.psd",new Blob(["replaced"]));
      return [await(await saved.getFile()).text(),(await entries.find(e=>e.file.name==="04.psd").handle.getFile()).size];
    }),["replaced",psd[3].data.length]);
    const kept=[{...psd[0],data:Buffer.from("replaced")},...psd.slice(1)];
    verify(file,entries,kept);await independent(app,file,[...entries,...kept]);
  });
  await t.test("Full import, 17 MiB member, change on disk, detached download",async()=>{
    fs.writeFileSync(file,rar5(entries));
    await book(app,file);
    const size=17*1024*1024+15;
    assert.deepEqual(await app.evaluate(async size=>{
      const {archive:a,entries}=rarBook;
      const data=new Uint8Array(size);data[0]=22;data[size-1]=91;
      const saved=await a.save(entries[0].handle,"large.psd",new Blob([data]));
      const f=await saved.getFile();
      return [f.size,...new Uint8Array(await f.slice(0,1).arrayBuffer()),...new Uint8Array(await f.slice(-1).arrayBuffer())];
    },size),[size,22,91]);
    verify(file,entries);
    fs.writeFileSync(file,rar5(entries,"External"));
    assert.deepEqual(await app.evaluate(async()=>{
      try{await rarBook.archive.save(rarBook.entries[1].handle,"late.psd",new Blob(["changed"]));return null;}
      catch(e){return [e.message,e.cause];}
    }),["archive changed","changed"]);
    const expected=fs.readFileSync(file);
    await book(app,file);
    assert.deepEqual(await app.evaluate(async()=>{
      const {archive:a,entries}=rarBook;
      const left=await a.save(entries[0].handle,"left.psd",new Blob(["Local"]),async blob=>{window.copy=blob;});
      const doc=await TypeRChapterArchive.open(new File([copy],"copy.rar"),null,/\.(png|psd)$/i);
      return [a.target,await(await left.getFile()).text(),doc.entries.map(e=>e.file.name).sort()];
    }),[null,"Local",["10.png","10.psd","2.png"]]);
    assert.deepEqual(fs.readFileSync(file),expected);
  });
  await t.test("Open in the editor and save editable lettering in its original archive",async()=>{
    fs.writeFileSync(file,rar5(entries));
    await app.pick(file);
    const props=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      handle.getFile=()=>{throw Error("Eager RAR");};
      const meta=await TypeRDesktop.openSource(handle);
      await TypeRApp.openFiles([{file:meta,handle}]);
      const {app,ops}=TypeRPhotoshop;
      ops.newText(120,100,"RAR");
      const saved=await TypeRApp.save(app.doc);
      return [saved,app.doc.name,app.doc.width,app.doc.height];
    });
    assert.deepEqual(props,[true,"2.psd",300,240]);
    verify(file,entries);
  });
  assert.deepEqual(app.problems,[]);
});
test("RAR counts files separately from comments and the quick-open index",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"limit.rar");
  const entries=Array.from({length:4999},(_,i)=>({name:"notes/"+i+".txt",data:Buffer.from("keep")}));
  const image={name:"章/".repeat(90)+"last.png",data:Buffer.from("last bytes")};
  const extras=[stored("QO",Buffer.from("ignored offsets"),0,3)];
  const write=()=>fs.writeFileSync(file,rar5([...entries,image],"comment",extras));
  write();
  assert.deepEqual(await book(app,file),["last.png"]);
  assert.equal(await app.evaluate(async()=>await(await rarBook.entries[0].handle.getFile()).text()),"last bytes");
  entries.push({name:"extra.txt",data:Buffer.from("extra")});
  write();
  await assert.rejects(book(app,file),/QuotaExceededError/);
});
test("RAR rejects unsafe entries and incomplete archives before editing",async t=>{
  const work=workspace(),app=await launch(work),file=path.join(work.dir,"unsafe.rar");
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const data=Buffer.from("test");
  const valid=rar5([{name:"a.png",data}]);
  const crc=Buffer.from(valid);crc[9]^=1;
  for(const [name,input]of Object.entries({
    filename:rar5([{name:"../a.png",data}]),duplicate:rar5([{name:"a.png",data},{name:"A.png",data}]),
    incomplete:valid.subarray(0,valid.length-1),crc,trailing:Buffer.concat([valid,data]),
    service:rar5([{name:"a.png",data}],"note",[stored("STM",data,0,3)])
  }))await t.test(name,async()=>{
    fs.writeFileSync(file,input);await assert.rejects(book(app,file));assert.deepEqual(fs.readFileSync(file),input);
  });
  await t.test("CRC of the requested page is checked before use",async()=>{
    const copy=Buffer.from(valid);copy[copy.indexOf(data)]^=1;
    fs.writeFileSync(file,copy);await book(app,file);
    await assert.rejects(app.evaluate(()=>rarBook.entries[0].handle.getFile()));
  });
});
