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
