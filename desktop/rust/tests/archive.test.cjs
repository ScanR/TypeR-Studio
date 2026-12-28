"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {archive,create}=require("./zip-fixture.cjs");
const read=async app=>app.evaluate(async()=>{
  const [handle]=await showOpenFilePicker();
  const file=await TypeRDesktop.openSource(handle);
  if(!file.metadataOnly)throw Error("Eager file");
  const chapter=await TypeRChapterArchive.open(file,handle,/\.(?:png|psd)$/i);
  window.book=chapter;
  return chapter.entries.map(e=>e.file.name);
});
test("A chapter is opened, read, saved and restored without loading the complete ZIP",async t=>{
  const work=workspace(),file=path.join(work.dir,"chapitre 章.zip");
  const original=create(file);
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.pick(file);
  await t.test("The file picker lists pages, the selected page is read separately",async()=>{
    assert.deepEqual(await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      handle.getFile=()=>{throw Error("Full ZIP read");};
      const meta=await TypeRDesktop.openSource(handle);
      await TypeRApp.openFiles([{file:meta,handle}]);
      const {app,ops}=TypeRPhotoshop;
      const first=app.doc;
      ops.newText(120,100,"First");
      const saved=await TypeRApp.save(first);
      await TypeRApp.goToPage(1);
      const second=app.doc;
      ops.newText(120,120,"Second");
      if(!await TypeRApp.save(second))throw Error("Second page");
      await TypeRApp.goToPage(0);
      ops.newText(88,180,"Revision 2");
      const again=await TypeRApp.save();
      return [meta.metadataOnly,saved,again,first.name,second.name];
    }),[true,true,true,"2.psd","10.psd"]);
  });
  await t.test("Untouched local records and original comment are byte exact",async()=>{
    const result=fs.readFileSync(file);
    for(const [name,bytes] of original.raw)assert.ok(result.includes(bytes),name);
    assert.deepEqual(result.subarray(-original.comment.length),original.comment);
    if(process.platform==="darwin")require("node:child_process").execFileSync("unzip",["-tq",file]);
  });
  await app.close({flush:true});app=await launch(work);
  await t.test("Restore reattaches the selected page and reads all new PSDs",async()=>{
    assert.deepEqual(await app.evaluate(async()=>{
      await TypeRApp.pagesComing();
      const names=TypeRApp.chapter().pages.map(e=>e.name);
      const read=()=>TypeRPhotoshop.app.doc.state.layers.filter(l=>l.kind==="text").map(l=>l.params.layerText.textKey).sort();
      await TypeRApp.goToPage(1);const b=read();
      await TypeRApp.goToPage(0);
      return [names,!!TypeRPhotoshop.app.doc.handle?.archive,b,read()];
    }),[["2.psd","10.psd"],true,["Second"],["First","Revision 2"]]);
  });
  await t.test("External edit cannot be overwritten by a stale session",async()=>{
    fs.writeFileSync(file,"An external revision");
    assert.deepEqual(await app.evaluate(async()=>{
      const {ops,app}=TypeRPhotoshop;
      ops.newText(14,42,"Keep this open");
      const ok=await TypeRApp.save();
      return [ok,TypeRPhotoshop.isDirty(app.doc)];
    }),[false,true]);
    assert.equal(fs.readFileSync(file,"utf8"),"An external revision");
    assert.deepEqual(fs.readdirSync(work.dir).filter(v=>v.startsWith(".typer-")),[]);
  });
});
test("ZIP member checks and serialised rewrites",async t=>{
  const work=workspace(),app=await launch(work),file=path.join(work.dir,"source.zip");
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const data=Buffer.from("pixel");
  for(const [caseName,entries]of Object.entries({
    traversal:[{name:"a/../page.png"}],absolute:[{name:"/page.png"}],windows:[{name:"C:\\a.png"}],
    duplicate:[{name:"e\u0301.png"},{name:"É.png"}],encrypted:[{name:"a.png",flags:1}],
    header:[{name:"page.png",localName:"other.png"}],oversize:[{name:"a.png",specifiedSize:256*1024*1024+1}]
  }))await t.test("Reject "+caseName,async()=>{
    fs.writeFileSync(file,archive(entries).bytes);
    await app.pick(file);
    await assert.rejects(read(app));
  });
  for(const entry of [{name:"a.png",data,store:true,crc:4},{name:"a.png",data,specifiedSize:3},{name:"a.png",data,method:40}]){
    await t.test("Unreadable member "+JSON.stringify(entry),async()=>{
      fs.writeFileSync(file,archive([entry]).bytes);
      await app.pick(file);await read(app);
      await assert.rejects(app.evaluate(()=>book.entries[0].handle.getFile()));
    });
  }
  await t.test("A failed write releases its lock, concurrent saves preserve both revisions",async()=>{
    create(file);await app.pick(file);await read(app);
    assert.deepEqual(await app.evaluate(async()=>{
      const {entries,archive:a}=book;
      const [left,right]=entries.map(x=>x.handle);
      const stream=await a.target.createWritable({mode:"exclusive"});
      let denied=false;
      try{await a.save(left,"left.psd",new Blob(["blocked"]));}catch{denied=true;}
      await stream.abort();
      const out=await Promise.all([a.save(left,"left.psd",new Blob(["Left"])),a.save(right,"right.psd",new Blob(["Right"]))]);
      const saved=await a.save(out[0],"left.psd",new Blob(["Latest"]));
      const data=TypeRKit.zipEntries(await (await a.target.getFile()).arrayBuffer(),true);
      const all=await Promise.all(data.entries.filter(e=>/\.psd$/.test(e.name)).map(async e=>new TextDecoder().decode(await data.read(e))));
      return [denied,all.sort(),await (await saved.getFile()).text()];
    }),[true,["Latest","Right"],"Latest"]);
  });
  await t.test("A failed 67 MiB stream leaves the source intact, a retry reads the whole saved member",async()=>{
    create(file);const before=fs.readFileSync(file);
    await app.pick(file);await read(app);
    assert.deepEqual(await app.evaluate(async()=>{
      const {entries,archive:a}=book;
      a.target.getFile=()=>{throw Error("Read whole chapter");};
      const piece=new Uint8Array(1024*1024);
      piece[24]=74;piece[piece.length-2]=231;
      const blob=new Blob([...Array(67).fill(piece),new Uint8Array([19,116])]);
      const slice=blob.slice.bind(blob);
      blob.arrayBuffer=()=>{throw Error("Read whole page");};
      blob.slice=(a,b)=>{if(a)throw Error("Interrupted");return slice(a,b);};
      window.retryArchive=async()=>{
        blob.slice=slice;
        const handle=await a.save(entries[0].handle,"2.psd",blob);
        const saved=await handle.getFile();
        return [saved.size,...new Uint8Array(await saved.slice(-4).arrayBuffer()),
          ...new Uint8Array(await saved.slice(64*1024*1024+24,64*1024*1024+25).arrayBuffer())];
      };
      return a.save(entries[0].handle,"2.psd",blob).then(()=>false,e=>e.message==="Interrupted");
    }),true);
    assert.deepEqual(fs.readFileSync(file),before);
    assert.deepEqual(await app.evaluate(()=>retryArchive(),null,90000),[67*1024*1024+2,231,0,19,116,74]);
    if(process.platform==="darwin")require("node:child_process").execFileSync("unzip",["-tq",file]);
  });
  await t.test("Downloaded copy is independent of the original file",async()=>{
    create(file);const before=fs.readFileSync(file);await app.pick(file);await read(app);
    assert.deepEqual(await app.evaluate(async()=>{
      const {entries,archive:a}=book;let result;
      await a.save(entries[0].handle,"copied.psd",new Blob(["copy"]),blob=>{result=blob;});
      const all=TypeRKit.zipEntries(await result.arrayBuffer(),true);
      const entry=all.entries.find(e=>/\.psd$/.test(e.name));
      const other=await entries[1].handle.getFile();
      return [a.target,other.size>30,new TextDecoder().decode(await all.read(entry))];
    }),[null,true,"copy"]);
    assert.deepEqual(fs.readFileSync(file),before);
  });
});

test("Short page reads do not replace an archive member, including in the single-request path",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {rar5}=require("./rar-fixture.cjs");
  const entries=[{name:"page.psd",data:Buffer.from("previous page")}];
  for(const [kind,bytes] of [["zip",archive(entries).bytes],["rar",rar5(entries)]]){
    await t.test(kind,async()=>{
      const file=path.join(work.dir,"intact."+kind);
      fs.writeFileSync(file,bytes);
      await app.pick(file);
      const output=await app.evaluate(async()=>{
        const [handle]=await showOpenFilePicker();
        const meta=await TypeRDesktop.openSource(handle);
        const {archive:a,entries}=await TypeRChapterArchive.open(meta,handle,/\.psd$/i);
        const original=entries[0].handle;
        const change=async large=>{
          const blob=new Blob([new Uint8Array(large?16*1024*1024+57:100)]);
          if(large){
            const slice=blob.slice.bind(blob);
            blob.slice=(start,end)=>slice(start,Math.min(end,blob.size-1));
          }else blob.arrayBuffer=async()=>new ArrayBuffer(99);
          return a.save(original,"page.psd",blob).then(()=>false,e=>e.name==="DataError");
        };
        const single=await change(false),stream=await change(true);
        const previous=await original.getFile().then(f=>f.text(),e=>e.name);
        return [single,stream,previous];
      },null,30000);
      assert.deepEqual(output,[true,true,"previous page"]);
      assert.deepEqual(fs.readFileSync(file),bytes);
      await app.pick(file);
      assert.deepEqual(await app.evaluate(async()=>{
        const [handle]=await showOpenFilePicker();
        const meta=await TypeRDesktop.openSource(handle);
        const {archive:a,entries}=await TypeRChapterArchive.open(meta,handle,/\.psd$/i);
        const saved=await a.save(entries[0].handle,"page.psd",new Blob(["retried"]));
        return (await saved.getFile()).text();
      }),"retried");
    });
  }
  assert.deepEqual(app.problems,[]);
});
