"use strict";
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {archive}=require("./zip-fixture.cjs");
const {rar5}=require("./rar-fixture.cjs");
const {layered,sample}=require("./psd-fixture.cjs");
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");

test("PSD and PSB snapshots belong to one archive member even after the chapter changes",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const flat=path.join(work.dir,"flat.psd");
  sample(flat,{w:1024,h:768});
  const entries=[
    {name:"Dossier/1.psd",data:fs.readFileSync(flat),store:true},
    {name:"Dossier/2.psd",data:layered({w:736,h:769,compression:1,mask:true}),descriptor:true},
    {name:"Dossier/3.psb",data:layered({w:595,h:569,compression:0,big:true,mask:true,depth:16}),store:true}
  ];
  const bad={name:"other.psd",data:Buffer.alloc(1048592,0x82),store:true};
  const page=async()=>{
    const [handle]=await showOpenFilePicker();
    const meta=await TypeRDesktop.openSource(handle);
    window.book=await TypeRChapterArchive.open(meta,handle,/\.ps[db]$/i);
    window.digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),x=>x.toString(16).padStart(2,"0")).join("");
    window.draw=async model=>{
      const pixels=async c=>c&&[c.width,c.height,await digest(c.getContext("2d").getImageData(0,0,c.width,c.height).data)];
      const list=[];
      for(const row of model.layers){
        list.push([row.name,row.kind,await pixels(row.bitmap||row.raw?.canvas),await pixels(row.raw?.mask?.canvas)]);
      }
      return [model.width,model.height,list];
    };
    return book.entries.length;
  };
  for(const kind of ["zip","rar"])await t.test(kind,async()=>{
    const name=path.join(work.dir,"Illustrations."+kind);
    const all=[...entries,bad];
    fs.writeFileSync(name,kind==="zip"?archive(all).bytes:rar5(all));
    await app.pick(name);
    assert.equal(await app.evaluate(page),4);
    for(const entry of entries){
      const result=await app.evaluate(async path=>{
        const D=TypeRDesktop;
        const handle=book.entries.find(e=>e.handle.path===path).handle;
        const file=await handle.getFile(),index=await D.openSource(handle);
        if(!index.metadataOnly)throw Error("Eager page "+path);
        const first=await D.psdIndex(index);
        if(!first||first.buffer.byteLength>1024)throw Error("Unexpected index");
        const regular=await TypeRPSD.read(await file.arrayBuffer(),file.name,file);
        const indexed=await TypeRPSD.readIndexed(index,file.name);
        if(!indexed)throw Error("No indexed read "+path);
        const copy=await D.sourceBlob(index);
        const ref=await draw(regular),out=await draw(indexed);
        const id=first.original.snapshot;
        const denied=await __typerTestCall("decode/psd-range",{snapshot:id,start:index.size-1,end:index.size+1}).then(()=>false,()=>true);
        const moved=first.buffer;
        structuredClone(moved,{transfer:[moved]});
        const again=await D.psdIndex(index);
        window.retained={index,handle,drawn:out};
        return {ref,out,denied,ok:copy instanceof File&&file instanceof File&&copy.name===file.name&&copy.lastModified===file.lastModified,
          head:await digest(await index.slice(0,26).arrayBuffer()),tail:await digest(await index.slice(-79).arrayBuffer()),
          header:await digest(again.buffer.slice(0,26)),whole:await digest(await copy.arrayBuffer())};
      },entry.name,30000);
      assert.deepEqual(result.out,result.ref);
      assert.ok(result.ok&&result.denied);
      assert.equal(result.whole,hash(entry.data));
      assert.equal(result.head,hash(entry.data.subarray(0,26)));
      assert.equal(result.header,result.head);
      assert.equal(result.tail,hash(entry.data.subarray(-79)));
    }
    const fallback=await app.evaluate(async()=>{
      const h=book.entries.find(e=>e.handle.path==="other.psd").handle;
      const file=await TypeRDesktop.openSource(h);
      return [file instanceof File,await digest(await file.arrayBuffer())];
    });
    assert.deepEqual(fallback,[true,hash(bad.data)]);
    fs.appendFileSync(name,"changed");
    const report=await app.evaluate(async()=>{
      const {handle,index,drawn}=retained;
      const denied=await TypeRDesktop.openSource(handle).then(()=>false,()=>true);
      return [denied,await digest(await index.arrayBuffer()),drawn,await draw(await TypeRPSD.readIndexed(index,index.name))];
    });
    assert.equal(report[0],true);
    assert.equal(report[1],hash(entries.at(-1).data));
    assert.deepEqual(report[2],report[3]);
  });
  await t.test("A wrong CRC is refused before indexing",async()=>{
    const name=path.join(work.dir,"Broken.zip");
    fs.writeFileSync(name,archive([{...entries[0],crc:1234}]).bytes);
    await app.pick(name);
    assert.equal(await app.evaluate(page),1);
    assert.ok(await app.evaluate(async()=>TypeRDesktop.openSource(book.entries[0].handle).then(()=>false,()=>true)));
  });
  assert.deepEqual(app.problems,[]);
});

for(const kind of ["zip","rar"])test("A large layered member keeps its original pixels through two "+kind+" rewrites",async t=>{
  const work=workspace(),file=path.join(work.dir,"Tome 章."+kind);
  const items=[
    {name:"Dossier/1.psd",data:layered({w:736,h:769,compression:1,mask:true}),descriptor:true},
    {name:"Dossier/2.psd",data:layered({w:704,h:784,compression:0,mask:true}),store:true}
  ];
  fs.writeFileSync(file,kind==="zip"?archive(items).bytes:rar5(items));
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const inspect=async()=>{
    window.rasterHashes=async model=>{
      const image=async canvas=>!canvas?null:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
        canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data)));
      const layers=[];
      for(const row of model.layers){
        if(row.kind!=="text")layers.push([row.name,await image(row.bitmap||row.raw?.canvas),await image(row.raw?.mask?.canvas)]);
      }
      return layers;
    };
    window.assureArchiveIndex=()=>{
      window.memberCount=0;
      const member=TypeRDesktop.archivePsd;
      TypeRDesktop.archivePsd=async(...args)=>{
        const file=await member(...args);
        if(!file?.metadataOnly)throw Error("Eager body "+file?.name);
        memberCount++;
        return file;
      };
    };
    assureArchiveIndex();
  };
  await app.pick(file);
  await app.evaluate(inspect);
  const first=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    handle.getFile=()=>{throw Error("Full chapter read");};
    const meta=await TypeRDesktop.openSource(handle);
    await TypeRApp.openFiles([{file:meta,handle}]);
    const {app,ops}=TypeRPhotoshop;
    const before=await rasterHashes(app.doc.state);
    if(!before.some(layer=>layer[1]&&layer[2]))throw Error("No mask in the test document");
    ops.newText(120,260,"Recorded");
    if(!await TypeRApp.save())throw Error("First save");
    await TypeRApp.goToPage(1);
    const other=await rasterHashes(app.doc.state);
    ops.newText(112,240,"Next");
    if(!await TypeRApp.save())throw Error("Second save");
    return {before,other,reads:memberCount};
  },undefined,45000);
  assert.ok(first.reads>=2);
  assert.deepEqual(app.problems,[]);
  await app.close({flush:true});app=await launch(work);
  await app.evaluate(inspect);
  const saved=await app.evaluate(async()=>{
    await TypeRApp.pagesComing();
    const out=[];
    for(const n of [0,1]){
      await TypeRApp.goToPage(n);
      const {state,handle}=TypeRPhotoshop.app.doc;
      const text=state.layers.filter(l=>l.kind==="text").map(l=>l.params.layerText.textKey);
      out.push([!!handle?.archive,text,await rasterHashes(state)]);
    }
    return out;
  },undefined,45000);
  assert.deepEqual(saved,[[true,["Recorded"],first.before],[true,["Next"],first.other]]);
  assert.deepEqual(app.problems,[]);
});

test("An indexed page starts reading immediately and keeps the opening notice through a slow read",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const pathName=path.join(work.dir,"Encrage.psd");
  sample(pathName,{w:1024,h:768});
  await app.pick(pathName);
  const state=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    const host=TypeRDesktop,file=await host.openSource(handle),read=host.psdIndex;
    if(!file.metadataOnly)throw Error("Expected an indexed source");
    const busy=document.getElementById("busy"),frame=window.requestAnimationFrame;
    let frames=0,noticed=false,opening;
    host.psdIndex=async source=>{
      await new Promise(resolve=>frame.call(window,resolve));
      noticed=!busy.hidden&&busy.textContent.includes(file.name);
      return read(source);
    };
    try{
      // An indexed file already waits for the asynchronous reader. Any
      // request made before the first await would add a frame of delay.
      window.requestAnimationFrame=callback=>{frames++;return frame.call(window,callback);};
      try{opening=TypeRApp.openFiles([{file,handle}]);}
      finally{window.requestAnimationFrame=frame;}
      await opening;
      return {frames,noticed,hidden:busy.hidden,name:TypeRPhotoshop.app.doc?.name};
    }finally{host.psdIndex=read;}
  });
  assert.deepEqual(state,{frames:0,noticed:true,hidden:true,name:"Encrage.psd"});
  assert.deepEqual(app.problems,[]);
});
