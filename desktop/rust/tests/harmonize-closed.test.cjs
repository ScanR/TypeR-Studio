"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
const {fixtures,prepare,openChapter}=require("./chapter.cjs");
const {sample}=require("./psd-fixture.cjs");
const {archive}=require("./zip-fixture.cjs");
const {rar5}=require("./rar-fixture.cjs");

const at=1700000000;
function book(folder,kind,dest,replacement){
  const entries=["000.png","001.psd","002.psd"].map((name,i)=>({
    name,data:fs.readFileSync(i&&replacement||path.join(folder,name)),store:true
  }));
  fs.writeFileSync(dest,kind==="rar"?rar5(entries):archive(entries).bytes);
  fs.utimesSync(dest,at,at);
}
async function track(){
  const D=TypeRDesktop,H=TypeRHarmonize;
  const open=D.openSource,read=H.digest;
  const hits=window.__hits={open:[],digest:[]};
  D.openSource=function(handle){
    hits.open.push(handle.name);
    return open(handle);
  };
  H.digest=async doc=>{
    const result=await read(doc);
    hits.digest.push(result.width);
    return result;
  };
}
async function run(){
  const hits=window.__hits;
  hits.open.length=hits.digest.length=0;
  await TypeRApp.panelQuickAction("page");
  return {open:hits.open,digest:hits.digest,docs:TypeRPhotoshop.app.docs.length};
}
const expected=(open=[],digest=[])=>({open,digest,docs:1});
for(const kind of ["folder","zip","rar"])test("Harmonize reuses only verified closed pages in a "+kind,async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,3,400,716);
  const original=path.join(folder,"001.psd"),replacement=path.join(work.dir,"changed.psd");
  // This fixture normally hard-links the scans. Use independent files so
  // replacing the first one does not change the second inode's link count.
  const neighbour=path.join(folder,"002.psd");
  fs.unlinkSync(neighbour);
  fs.copyFileSync(original,neighbour);
  sample(replacement,{w:716,h:400});
  for(const name of [original,replacement])fs.utimesSync(name,at,at);
  assert.equal(fs.statSync(original).size,fs.statSync(replacement).size);
  await app.evaluate(()=>TypeRApp.setWorkspace("solo",true));
  if(kind==="folder"){
    await prepare(app,"rust",folder);
    await app.evaluate(openChapter,3);
  }else{
    const first=path.join(work.dir,"first."+kind);
    book(folder,kind,first);
    await app.pick(first);
    await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      await TypeRApp.openFiles([{file:await TypeRDesktop.openSource(handle),handle}]);
    });
  }
  await app.evaluate(track);
  assert.deepEqual(await app.evaluate(run),expected(["001.psd","002.psd"],[400,400]));
  assert.deepEqual(await app.evaluate(run),expected());
  if(kind==="folder"){
    // The old timestamp and byte count still agree after replacement.
    fs.renameSync(replacement,original);
  }else{
    await app.pick(replacement);
    await app.evaluate(async()=>{
      const [source]=await showOpenFilePicker();
      const page=TypeRApp.chapterPage("web-file://001.psd");
      await page.handle.archive.save(page.handle,page.file.name,await source.getFile());
    });
  }
  assert.deepEqual(await app.evaluate(run),expected(["001.psd"],[716]));
  assert.deepEqual(await app.evaluate(run),expected());
  if(kind!=="folder"){
    const other=path.join(work.dir,"second."+kind);
    book(folder,kind,other,replacement);
    await app.pick(other);
    const stamps=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const file=await TypeRDesktop.openSource(handle);
      const {entries}=await TypeRChapterArchive.open(file,handle,/\.(?:png|psd)$/i);
      const old=["000.png","001.psd","002.psd"].map(n=>TypeRApp.chapterPage("web-file://"+n));
      const stamp=async page=>TypeRPhotoshop.ops.fileStamp(await page.handle.getFile());
      const other=entries.filter(e=>e.file.name.endsWith(".psd"));
      const same=[await stamp(old[2]),await stamp(other.find(e=>e.file.name==="002.psd"))];
      TypeRApp.setPages([old[0],...other],true,true,true);
      return same;
    });
    assert.equal(stamps[0],stamps[1]);
    assert.deepEqual(await app.evaluate(run),expected(["001.psd","002.psd"],[716,716]));
    assert.deepEqual(await app.evaluate(run),expected());
    // Replacing an archive behind the editor must invalidate the entire
    // grant. The cache cannot bypass the usual missing-page indication.
    fs.renameSync(other,other+".old");
    book(folder,kind,other,replacement);
    assert.deepEqual(await app.evaluate(run),expected(["001.psd","002.psd"]));
    assert.deepEqual(await app.evaluate(()=>["001.psd","002.psd"].map(n=>
      TypeRApp.chapterPage("web-file://"+n).missing)),[true,true]);
    assert.deepEqual(app.problems.map(log=>log[0]),Array(2).fill("TypeR web: a page of the chapter couldn't be read"));
  }else assert.deepEqual(app.problems,[]);
});

test("Harmonizing a folder rechecks pages after a slow read changes the rest of the chapter",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,4,400,716);
  const a=path.join(folder,"001.psd"),b=path.join(folder,"002.psd"),c=path.join(folder,"003.psd");
  for(const name of [b,c]){
    fs.unlinkSync(name);
    fs.copyFileSync(a,name);
  }
  for(const name of [a,b,c])fs.utimesSync(name,at,at);
  const change=name=>{
    const f=path.join(work.dir,"changed");
    sample(f,{w:716,h:400});fs.utimesSync(f,at,at);
    fs.renameSync(f,name);
  };
  await app.evaluate(()=>TypeRApp.setWorkspace("solo",true));
  await prepare(app,"rust",folder);
  await app.evaluate(openChapter,4);
  await app.evaluate(track);
  assert.deepEqual(await app.evaluate(run),expected(["001.psd","002.psd","003.psd"],[400,400,400]));
  await app.evaluate(()=>{
    const D=TypeRDesktop,check=D.verifiedPages;
    window.calls=[];
    if(check)D.verifiedPages=async entries=>{
      const n=await check(entries);
      calls.push([entries.length,n]);
      return n;
    };
    const h=TypeRHarmonize,read=h.digest;
    h.digest=async doc=>{
      if(!window.continueScan)await new Promise(r=>{window.continueScan=r;});
      return read(doc);
    };
  });
  assert.deepEqual(await app.evaluate(run),expected());
  assert.deepEqual(await app.evaluate(()=>calls),[[3,3]]);
  change(b);
  await app.evaluate("(()=>{window.pauseScan=("+run+")();return true;})()");
  await app.waitForFunction(()=>!!window.continueScan);
  change(c);
  assert.deepEqual(await app.evaluate(()=>{window.continueScan();return window.pauseScan;}),
    expected(["002.psd","003.psd"],[716,716]));
  assert.deepEqual(await app.evaluate(()=>calls),[[3,3],[3,1],[1,0]]);
  assert.deepEqual(await app.evaluate(run),expected());
  assert.deepEqual(app.problems,[]);
});

test("Page checks respect the limit and do not skip a complete group",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,66,79,97);
  await app.evaluate(()=>TypeRApp.setWorkspace("solo",true));
  await prepare(app,"rust",folder);
  await app.evaluate(openChapter,66);
  await app.evaluate(track);
  const first=await app.evaluate(run,null,30000);
  assert.equal(first.digest.length,65);
  const bad=await app.evaluate(async()=>{
    const D=TypeRDesktop,check=D.verifiedPages;
    window.calls=[];
    D.verifiedPages=async entries=>{
      const n=await check(entries);
      calls.push([entries.length,n]);
      return n;
    };
    return Promise.all([[],Array(65).fill({})].map(files=>
      __typerTestCall("fs/verified",{files}).then(()=>"accepted",e=>e.name)));
  });
  assert.deepEqual(bad,["TypeMismatchError","TypeMismatchError"]);
  assert.deepEqual(await app.evaluate(run),expected());
  assert.deepEqual(await app.evaluate(()=>calls),[[64,64],[1,1]]);
  assert.deepEqual(app.problems,[]);
});

test("A page assigned a new file during verification uses its new text immediately",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,3,400,716);
  const replacement=path.join(work.dir,"002.psd");
  sample(replacement,{w:716,h:400});
  await app.evaluate(()=>TypeRApp.setWorkspace("solo",true));
  await prepare(app,"rust",folder);
  await app.evaluate(openChapter,3);
  await app.evaluate(track);
  assert.deepEqual(await app.evaluate(run),expected(["001.psd","002.psd"],[400,400]));
  await app.pick(replacement);
  await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    const page=TypeRApp.chapterPage("web-file://002.psd"),file=await handle.getFile();
    const D=TypeRDesktop,check=D.verifiedPages;
    D.verifiedPages=entries=>{
      D.verifiedPages=check;
      const pending=check(entries);
      page.handle=handle;
      page.file=file;
      return pending;
    };
  });
  assert.deepEqual(await app.evaluate(run),expected(["002.psd"],[716]));
  assert.deepEqual(await app.evaluate(run),expected());
  assert.deepEqual(app.problems,[]);
});
