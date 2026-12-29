"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
const {fixtures,prepare,openChapter}=require("./chapter.cjs");
const {sample,layered}=require("./psd-fixture.cjs");
const {archive}=require("./zip-fixture.cjs");
const {rar5}=require("./rar-fixture.cjs");

for(const kind of ["folder","zip","rar","layers"])test("Reading View keeps a closed page and its annotations intact in "+kind,async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,2,47,63);
  const note="Vérifier la bulle 章";
  const data={approved:true,notes:[{x:0.2,y:0.6,text:note}]};
  const text=Buffer.from(JSON.stringify([{kind:"reading",data}])).toString("base64");
  const metadata=Buffer.from('<xmpmeta typer:studio="'+text+'"/>');
  const w=791,h=1011;
  sample(path.join(folder,"001.psd"),{w,h,metadata,pack:true});
  if(kind==="layers"){
    // The Photoshop compatibility marker explicitly disables the composite.
    const raw=layered({w,h,mode:3,compression:1,alpha:false});
    const marker=Buffer.from("3842494d0421000000000005000000010000","hex");
    const length=Buffer.alloc(4);
    length.writeUInt32BE(marker.length);
    fs.writeFileSync(path.join(folder,"001.psd"),Buffer.concat([raw.subarray(0,30),length,marker,raw.subarray(34)]));
  }
  if(kind==="folder"||kind==="layers"){
    await prepare(app,"rust",folder);
    await app.evaluate(openChapter,2);
  }else{
    const entries=["000.png","001.psd"].map(name=>({name:"Été/"+name,data:fs.readFileSync(path.join(folder,name))}));
    const pathOnDisk=path.join(work.dir,"pages."+kind);
    fs.writeFileSync(pathOnDisk,kind==="zip"?archive(entries).bytes:rar5(entries));
    await app.pick(pathOnDisk);
    await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      await TypeRApp.openFiles([{file:await TypeRDesktop.openSource(handle),handle}]);
    });
  }
  await app.evaluate(()=>{
    const ref=TypeRApp.chapterPage("web-file://001.psd");
    if(!ref||TypeRPhotoshop.app.doc?.name!=="000.png")throw Error("Chapter import failed");
    const handle=ref.handle,raw=handle.getFile.bind(handle);
    const send=Worker.prototype.postMessage;
    window.composites=0;
    Worker.prototype.postMessage=function(data,...rest){
      if(data?.ask==="composite")composites++;
      return send.call(this,data,...rest);
    };
    window.testReads=0;
    handle.getFile=()=>{testReads++;return raw();};
    const command=TypeRApp.MENUS.flatMap(([,items])=>items).find(i=>i?.label==="Reading View…");
    if(!command?.enabled())throw Error("No Reading View");
    window.reviewDone=command.action();
  });
  await app.waitForFunction(()=>document.querySelector(".letter-nav button:nth-child(3)"));
  await app.evaluate(()=>{document.querySelector(".letter-nav button:nth-child(3)").click();});
  await app.waitForFunction(()=>document.querySelector(".letter-side strong")?.textContent==="001.psd");
  const got=await app.evaluate(()=>{
    const canvas=document.querySelector(".letter-page canvas");
    const pixel=canvas.getContext("2d").getImageData(0,0,1,1);
    const notes=Array.from(document.querySelectorAll(".letter-note textarea"),x=>x.value);
    return {image:[canvas.width,canvas.height,...pixel.data],notes,composites,reads:testReads,open:TypeRPhotoshop.app.docs.map(d=>d.name)};
  });
  if(kind==="layers"){
    assert.deepEqual(got,{image:[w,h,33,44,55,255],notes:[],composites:0,reads:1,open:["000.png"]});
  }else assert.deepEqual(got,{image:[w,h,255,255,255,255],notes:[note],composites:0,reads:0,open:["000.png"]});
  await app.evaluate(async()=>{
    document.querySelector("dialog[open] .modal__foot button:last-child").click();
    await reviewDone;
  });
  assert.deepEqual(app.problems,[]);
});

for(const kind of ["zip","rar"])test("Flow verifies "+kind+" members and follows the current archive revision",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"chapitre."+kind);
  const local=path.join(work.dir,"01.psb");
  sample(local,{w:677,h:941,depth:16,big:true,mode:1,pack:true});
  const entries=[{name:"Été/01.psb",data:fs.readFileSync(local)}];
  fs.writeFileSync(file,kind==="zip"?archive(entries).bytes:rar5(entries));
  await app.pick(file);
  await app.pick(local);
  const result=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker(),[real]=await showOpenFilePicker();
    const meta=await TypeRDesktop.openSource(handle);
    const chapter=await TypeRChapterArchive.open(meta,handle,/\.psb$/);
    const current=chapter.entries[0].handle;
    window.oldHandle=current;
    const see=TypeRDesktop.pagePreview;
    const bytes=async (ask,source)=>new Uint8Array(await see(ask,source,null,215));
    const checks=[];
    for(const ask of ["reading","picture"]){
      const a=await bytes(ask,real),b=await bytes(ask,current);
      checks.push(a.byteLength>24&&a.byteLength===b.byteLength&&a.every((v,i)=>v===b[i]));
    }
    const a=await see("margins",real),b=await see("margins",current);
    checks.push(!!b?.margins&&JSON.stringify(a)===JSON.stringify(b));
    const {estimated}=await see("size",current);
    checks.push(estimated?.[0]===677&&estimated?.[1]===941);
    return checks;
  });
  assert.deepEqual(result,[true,true,true,true]);
  sample(local,{w:186,h:227,big:true});
  await app.pick(local);
  assert.deepEqual(await app.evaluate(async()=>{
    const [file]=await showOpenFilePicker();
    const edited=await oldHandle.archive.save(oldHandle,oldHandle.name,await file.getFile());
    const sizes=[];
    for(const h of [oldHandle,edited]){
      const packed=await TypeRDesktop.pagePreview("picture",h,null,80);
      const {estimated}=await TypeRDesktop.pagePreview("size",h);
      sizes.push([...new Uint32Array(packed,0,2),...estimated]);
    }
    return sizes;
  }),[[186,227,186,227],[186,227,186,227]]);
  fs.appendFileSync(file,"changed");
  assert.equal(await app.evaluate(async()=>{
    try{await TypeRDesktop.pagePreview("size",oldHandle);return false;}
    catch(error){return error.name;}
  }),"NotReadableError");
  assert.equal(await app.evaluate(async()=>{
    try{await TypeRDesktop.pagePreview("picture",oldHandle,null,100);return false;}
    catch(error){return error.name;}
  }),"NotReadableError");
  assert.deepEqual(app.problems,[]);
});

test("A correction made from a scaled closed preview survives a chapter rewrite and restart",async t=>{
  const work=workspace();
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,2,47,63);
  const marker={approved:true,notes:[{x:0.31,y:0.52,text:"Avant"}]};
  const text=Buffer.from(JSON.stringify([{kind:"reading",data:marker}])).toString("base64");
  sample(path.join(folder,"001.psd"),{w:1701,h:2093,metadata:Buffer.from('<xmpmeta typer:studio="'+text+'"/>')});
  const file=path.join(work.dir,"Notes.zip");
  fs.writeFileSync(file,archive(["000.png","001.psd"].map(name=>({name,data:fs.readFileSync(path.join(folder,name))}))).bytes);
  await app.pick(file);
  await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    await TypeRApp.openFiles([{file:await TypeRDesktop.openSource(handle),handle}]);
    const menu=TypeRApp.MENUS.flatMap(([,items])=>items).find(i=>i?.label==="Reading View…");
    window.reviewDone=menu.action();
  });
  await app.waitForFunction(()=>document.querySelector(".letter-nav button:nth-child(3)"));
  await app.evaluate(()=>{document.querySelector(".letter-nav button:nth-child(3)").click();});
  await app.waitForFunction(()=>document.querySelector(".letter-side strong")?.textContent==="001.psd");
  const edit=await app.evaluate(async()=>{
    const c=document.querySelector(".letter-page canvas");
    const field=document.querySelector(".letter-note textarea");
    const before=[c.width,c.height,field.value,TypeRPhotoshop.app.docs.length];
    field.value="Décaler la bulle 章";
    field.dispatchEvent(new Event("input",{bubbles:true}));
    document.querySelector("dialog[open] .modal__foot button:last-child").click();
    await reviewDone;
    const doc=TypeRPhotoshop.app.docs.find(doc=>doc.name==="001.psd");
    if(!doc||!doc.handle?.archive||!TypeRPhotoshop.isDirty(doc))throw Error("Correction not applied");
    if(!await TypeRApp.save(doc))throw Error("Cannot save the correction");
    return before;
  },null,30000);
  assert.deepEqual(edit,[1500,Math.round(2093*1500/1701),"Avant",1]);
  assert.deepEqual(app.problems,[]);
  await app.close({flush:true});
  app=await launch(work);
  await app.pick(file);
  const found=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    const meta=await TypeRDesktop.openSource(handle);
    const book=await TypeRChapterArchive.open(meta,handle,/\.psd$/);
    const page=book.entries.find(p=>p.handle.name==="001.psd");
    const packed=await TypeRDesktop.pagePreview("reading",page.handle,null,1500);
    const preview=TypeRDesktop.readingImage(packed);
    if(!preview)throw Error("Missing composite");
    return [preview.width,preview.height,TypeRPSD.readingOfXmp(preview.xmp)];
  });
  assert.deepEqual(found,[1701,2093,{approved:false,notes:[{x:0.31,y:0.52,text:"Décaler la bulle 章"}]}]);
  assert.deepEqual(app.problems,[]);
});
