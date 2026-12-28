"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {launch,workspace,wait}=require("./driver.cjs");

async function makePng(page,file) {
  const data=await page.evaluate(()=>{
    const canvas=document.createElement("canvas");
    canvas.width=800;canvas.height=1200;
    const c=canvas.getContext("2d");
    c.fillStyle="#fff";c.fillRect(0,0,800,1200);
    c.fillStyle="#c33";c.fillRect(100,100,300,300);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  fs.writeFileSync(file,Buffer.from(data,"base64"));
}
const waitDocs=(page,n)=>page.waitForFunction(count=>TypeRPhotoshop.app.docs.length===count,n,{timeout:15000});

test("TypeR Studio desktop",async t=>{
  const work=workspace(), folder=path.join(work.dir,"Été 漢字"),png=path.join(folder,"page 1.png"),psd=path.join(folder,"page 2.psd");
  fs.mkdirSync(folder);
  let page;
  t.after(async()=>{try{await page?.close();}finally{work.remove();}});
  page=await launch(work);
  await t.test("offline, local editor and panel, real frames and browser APIs",async()=>{
    await page.waitForFunction(()=>document.getElementById("panel-frame")?.contentDocument?.body?.innerText.length>0);
    const features=await page.evaluate(async()=>({
      url:location.href,frame:document.getElementById("panel-frame")?.contentWindow.TypeRDesktop===undefined,
      panel:document.getElementById("panel-frame")?.contentDocument.body.innerText.length>0,
      pickers:[showOpenFilePicker,showDirectoryPicker,showSaveFilePicker,queryLocalFonts].every(f=>typeof f==="function"),
      node:!!(window.require||window.process||window.cep_node),fonts:(await navigator.permissions.query({name:"local-fonts"})).state,
      title:document.querySelector(".mbar__title").textContent,secure:isSecureContext,
      frameTime:await new Promise(r=>requestAnimationFrame(r)),webp:TypeRApp.canWriteWebp,
      protected:(await fetch("/__studio/fs/list",{method:"POST",body:"{}"})).status
    }));
    assert.match(features.url,/^(typer:\/\/app|https:\/\/typer.app)\/web\//);
    assert.ok(features.pickers && !features.node && features.panel && features.frame && features.webp && features.secure,JSON.stringify(features));
    assert.equal(features.title,"TypeR Studio");
    assert.equal(features.fonts,"granted");
    assert.equal(features.protected,403);
    if(process.platform==="darwin") assert.ok(page.events.find(e=>e.event==="menu")?.data>5);
  });
  await t.test("font catalogue, face data and live installation in test profile",async()=>{
    const result=await page.evaluate(async()=>{
      const list=await queryLocalFonts();
      const f=list.find(f=>f.postscriptName==="ArialMT") || list[0];
      const bytes=new Uint8Array(await (await f.blob()).arrayBuffer());
      const face=await new FontFace("StudioTest",bytes).load();
      const installed=await TypeRDesktop.installFonts([{name:"../StudioTest.otf",bytes}]);
      const rejected=await TypeRDesktop.installFonts([{name:"failed.ttf",bytes:bytes.slice(0,30)}]);
      const recent=await TypeRDesktop.newFonts();
      const reread=await TypeRDesktop.readFont(recent[0].file);
      const unknown=await TypeRDesktop.readFont("../unknown");
      return {total:list.length,ps:f.postscriptName,loaded:face.status,installed,rejected,recent:recent.length,identical:reread.every((b,i)=>b===bytes[i]),unknown};
    });
    assert.ok(result.total>0 && result.ps);
    assert.equal(result.loaded,"loaded");
    assert.deepEqual(result.installed,{ok:true,count:1});
    assert.equal(result.rejected.ok,false);
    assert.equal(result.recent,1);assert.ok(result.identical);assert.equal(result.unknown,null);
    assert.equal(fs.readdirSync(path.join(work.profile,"TestFonts")).length,1);
  });
  await t.test("WebP lossless round trip, including alpha",async()=>{
    const result=await page.evaluate(async()=>{
      const c=document.createElement("canvas");c.width=128;c.height=64;
      const ctx=c.getContext("2d");
      ctx.fillStyle="#f00484";ctx.fillRect(3,5,121,52);
      const before=ctx.getImageData(0,0,128,64).data;
      const encoded=await TypeRDesktop.encodeWebp(c,1);
      const b=await createImageBitmap(encoded);
      ctx.clearRect(0,0,128,64);ctx.drawImage(b,0,0);
      const after=ctx.getImageData(0,0,128,64).data;
      return [b.width,b.height,encoded.type,after.every((v,i)=>v===before[i])];
    });
    assert.deepEqual(result,[128,64,"image/webp",true]);
  });
  await t.test("file picker, partial writes, cancellation, exclusivity, stream, external change",async()=>{
    await page.pick(folder);
    const result=await page.evaluate(async()=>{
      const dir=await showDirectoryPicker({mode:"readwrite"});
      const file=await dir.getFileHandle("test.txt",{create:true});
      const write=await file.createWritable({mode:"exclusive"});
      const conflict=await file.createWritable().then(()=>"bad",e=>e.name);
      await write.write("abcdef");await write.seek(1);await write.write("BC");await write.truncate(5);
      await write.close();
      const first=await (await file.getFile()).text();
      const cancel=await file.createWritable();await cancel.write("oops");await cancel.abort();
      const second=await (await file.getFile()).text();
      await new Blob(["012345"]).stream().pipeTo(await file.createWritable());
      const third=await (await file.getFile()).text();
      const bad=await dir.getFileHandle("../escaped.txt",{create:true}).then(()=>"bad",e=>e.name);
      window.__external=await file.createWritable();await window.__external.write("changed in editor");
      return [first,second,third,conflict,bad,file instanceof FileSystemFileHandle,await dir.resolve(file)];
    });
    assert.deepEqual(result.slice(0,3),["aBCde","aBCde","012345"]);
    assert.notEqual(result[3],"bad");assert.notEqual(result[4],"bad");
    assert.ok(result[5]);assert.deepEqual(result[6],["test.txt"]);
    const file=path.join(folder,"test.txt");
    fs.writeFileSync(file,"changed externally");
    assert.equal(await page.evaluate(()=>__external.close().then(()=>"bad",e=>e.name)),"InvalidModificationError");
    assert.equal(fs.readFileSync(file,"utf8"),"changed externally");
    fs.unlinkSync(file);
    assert.equal(await page.evaluate(()=>showOpenFilePicker().then(()=>"bad",e=>e.name)),"AbortError");
  });
  await t.test("reads and writes larger than one IPC chunk",async()=>{
    const file=path.join(folder,"large.psd");
    await page.pick(file);await page.pick(file);
    assert.deepEqual(await page.evaluate(async()=>{
      const out=await showSaveFilePicker();
      const data=new Uint8Array(17*1024*1024+15);
      for(let i=0;i<data.length;i++) data[i]=(i*3+9)%251;
      const stream=await out.createWritable();await stream.write(data);await stream.close();
      const [input]=await showOpenFilePicker();
      const got=new Uint8Array(await (await input.getFile()).arrayBuffer());
      return [await out.isSameEntry(input),data.length===got.length,got.every((v,i)=>v===data[i])];
    }),[true,true,true]);
    fs.unlinkSync(file);
  });
  await t.test("OS open PNG, editable PSD, atomic Save, clean page",async()=>{
    await makePng(page,png);
    page.send({cmd:"open",paths:[png]});
    await waitDocs(page,1);
    assert.deepEqual(await page.evaluate(()=>{const d=TypeRPhotoshop.app.doc;return [d.name,d.width,d.height,d.handle.constructor.name];}),["page 1.png",800,1200,"FileSystemFileHandle"]);
    await page.pick(psd);
    await page.evaluate(async()=>{
      const target=await showSaveFilePicker({suggestedName:"page 2.psd"});
      const writable=await target.createWritable();
      await writable.write(await TypeRPSD.write(TypeRPhotoshop.app.doc,target.name));
      await writable.close();
    });
    assert.equal(fs.readFileSync(psd).subarray(0,4).toString(),"8BPS");
    page.send({cmd:"open",paths:[psd]});
    await waitDocs(page,2);
    const inode=fs.statSync(psd).ino;
    assert.equal(await page.evaluate(async()=>{
      TypeRPhotoshop.ops.newLayer("From Rust");return TypeRApp.save();
    }),true);
    assert.notEqual(fs.statSync(psd).ino,inode);
    assert.deepEqual(fs.readdirSync(folder).sort(),["page 1.png","page 2.psd"]);
    assert.deepEqual(await page.evaluate(async()=>{
      const d=TypeRPhotoshop.app.doc;
      return [(await d.handle.getFile()).size,TypeRPhotoshop.isDirty(d)];
    }),[fs.statSync(psd).size,false]);
  });
  await t.test("restart preserves the session, handle and layer, edits save to same file",async()=>{
    assert.deepEqual(page.problems,[]);
    await page.close({flush:true});
    page=await launch(work);
    await waitDocs(page,2);
    const restored=await page.evaluate(async()=>{
      const {app,ops}=TypeRPhotoshop;
      const d=app.doc;
      const layers=d.state.layers.map(l=>l.name);
      const name=(await d.handle.getFile()).name;
      ops.newLayer("After restart");
      const saved=await TypeRApp.save();
      return {name,layers,saved};
    });
    assert.equal(restored.name,"page 2.psd");assert.ok(restored.layers.includes("From Rust"));assert.ok(restored.saved);
  });
  await t.test("reopen after external edit reuses existing tab",async()=>{
    await page.pick(psd);
    await page.evaluate(async()=>{
      const {ops,app}=TypeRPhotoshop,doc=app.doc;
      const at=doc.historyIndex;
      ops.newLayer("Changed elsewhere");
      const bytes=await TypeRPSD.write(doc,doc.name);
      ops.rollbackHistory(at);
      const target=await showSaveFilePicker();
      const w=await target.createWritable();await w.write(bytes);await w.close();
    });
    page.send({cmd:"open",paths:[psd]});
    await page.waitForFunction(()=>TypeRPhotoshop.app.doc.state.layers.some(layer=>layer.name==="Changed elsewhere"));
    assert.deepEqual(await page.evaluate(()=>[TypeRPhotoshop.app.docs.length,TypeRPhotoshop.isDirty(TypeRPhotoshop.app.doc)]),[2,false]);
    assert.deepEqual(page.problems,[]);
  });
  await t.test("uncached edit blocks immediate close",async()=>{
    await page.evaluate(()=>{TypeRPhotoshop.ops.newLayer("Do not lose");});
    const result=page.waitEvent("close-result");
    page.send({cmd:"close"});
    assert.equal(await result,false);
    assert.ok(await page.evaluate(()=>TypeRPhotoshop.app.doc.state.layers.some(l=>l.name==="Do not lose")));
  });
});

if(process.platform==="linux")test("WebKitGTK keeps the editor alive through a view transition",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  if(!await app.evaluate(()=>typeof document.startViewTransition==="function")){
    t.skip("No view transitions in the installed WebKitGTK");
    return;
  }
  // With some software compositor settings a transition can terminate
  // WebKit after a successful launch, even when canvas readback works.
  const kept=await app.evaluate(async()=>{
    const PS=TypeRPhotoshop;
    const doc=PS.ops.newDocument({name:"Test",width:440,height:672,resolution:72});
    const stage=document.getElementById("stage");
    await stage.animate([{opacity:.95},{opacity:1}],{duration:35}).finished;
    const transition=document.startViewTransition(()=>{stage.style.opacity=".95";});
    await transition.finished;
    await new Promise(requestAnimationFrame);
    return PS.app.doc===doc&&stage.style.opacity==="0.95";
  },null,10000);
  assert.equal(kept,true);
  assert.equal(app.events.filter(e=>e.event==="ready").length,1);
  assert.deepEqual(app.problems,[]);
});
