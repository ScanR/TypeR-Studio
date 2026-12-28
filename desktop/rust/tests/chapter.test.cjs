"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {openChapter,prepare,fixtures}=require("./chapter.cjs");
test("The folder and the restored chapter defer closed pages but keep script links",async t=>{
  const work=workspace(),pages=36;
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder,bytes}=fixtures(work.profile,pages,145,116);
  await prepare(app,"rust",folder);
  assert.equal((await app.evaluate(openChapter,pages)).count,pages);
  const evaluate=()=>app.evaluate(async()=>{
    await TypeRApp.pagesComing();
    const page=TypeRApp.chapterPage("web-file://005.psd");
    const content=await TypeRApp.chapterFile(page);
    return [page.file?.metadataOnly,page.file?.size,content instanceof File,content.size,content.name];
  });
  const expected=[true,bytes,true,bytes,"005.psd"];
  assert.deepEqual(await evaluate(),expected);
  await app.close({flush:true});
  app=await launch(work);
  assert.deepEqual(await evaluate(),expected);
  await app.evaluate(()=>TypeRApp.goToPage(5));
  assert.deepEqual(await app.evaluate(()=>[TypeRPhotoshop.app.doc.name,TypeRPhotoshop.app.doc.width]),["005.psd",145]);
  assert.deepEqual(app.problems,[]);
});

test("The panel opens closed pages through the native PSD reader without making a full File",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder,bytes}=fixtures(work.profile,3,1111,1243);
  await prepare(app,"rust",folder);
  await app.evaluate(openChapter,3);
  const result=await app.evaluate(async()=>{
    const path="web-file://002.psd",ref=TypeRApp.chapterPage(path);
    const {app,host,ops}=TypeRPhotoshop;
    const get=ref.handle.getFile;
    let reads=0;
    try{
      ref.handle.getFile=async()=>{reads++;return get.call(ref.handle);};
      const response=JSON.parse(await host.openFile(path,true));
      const {doc}=app;
      const linked=doc.handle&&await doc.handle.isSameEntry(ref.handle);
      const again=JSON.parse(await host.openFile(path,true));
      const loaded=[response.ok,again.documentKey===response.documentKey,doc.name,doc.width,doc.height,linked,reads];
      ops.closeDoc(doc);
      const full=await TypeRApp.chapterFile(ref);
      return {loaded,full:[full instanceof File,full.size]};
    }finally{delete ref.handle.getFile;}
  });
  assert.deepEqual(result.loaded,[true,true,"002.psd",1111,1243,true,0]);
  assert.deepEqual(result.full,[true,bytes]);
  assert.deepEqual(app.problems,[]);
});
