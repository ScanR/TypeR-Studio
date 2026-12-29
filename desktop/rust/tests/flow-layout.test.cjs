"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
const {fixtures}=require("./chapter.cjs");
const {sample}=require("./psd-fixture.cjs");
const {archive}=require("./zip-fixture.cjs");
const {rar5,rar4}=require("./rar-fixture.cjs");

const pack=(kind,items)=>kind==="zip"?archive(items).bytes:kind==="rar5"?rar5(items):rar4(items);
const fileOf=(work,kind)=>path.join(work.dir,"pages."+(kind==="zip"?"zip":"rar"));
function makeBook(work,kind){
  const {folder}=fixtures(work.profile,2,85,127);
  const local=path.join(work.dir,"001.psb");
  sample(local,{w:123,h:281,pack:true,big:true,mode:1,depth:16});
  const data=fs.readFileSync(local);
  const items=[{name:"000.png",data:fs.readFileSync(path.join(folder,"000.png"))}];
  for(let n=1;n<40;n++){
    const name=String(n).padStart(3,"0")+".psb";
    items.push({name,data,store:n%2===0,descriptor:n%3===0});
  }
  const last=path.join(work.dir,"040.psd");
  sample(last,{w:512,h:817});
  items.push({name:"040.psd",data:fs.readFileSync(last)});
  const file=fileOf(work,kind);
  fs.writeFileSync(file,pack(kind,items));
  return file;
}
async function fresh(t){
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  return {app,work};
}
for(const kind of ["zip","rar4","rar5"])test("Flow lays out distant "+kind+" pages before reading their pixels",async t=>{
  const {app,work}=await fresh(t);
  const file=makeBook(work,kind);
  await app.pick(file);
  await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    TypeRApp.setWorkspace("solo",true);
    await TypeRApp.openFiles([{file:await TypeRDesktop.openSource(handle),handle}]);
    const pages=TypeRApp.chapter().pages;
    if(pages.length!==41)throw Error("Chapter import failed");
    const last=TypeRApp.chapterPage("web-file://040.psd");
    window.lastReads=[];
    const get=last.handle.getFile.bind(last.handle);
    const preview=last.handle.readPreview.bind(last.handle);
    last.handle.getFile=()=>{lastReads.push("file");return get();};
    last.handle.readPreview=(...args)=>{lastReads.push(args[0]);return preview(...args);};
    TypeRApp.setWorkspace("flow",true);
  });
  await app.waitForFunction(()=>TypeRApp.flow()?.state().pages.at(-1)?.height===817,null,{timeout:3500});
  assert.deepEqual(await app.evaluate(()=>{
    const pages=TypeRApp.flow().state().pages;
    const tail=pages.slice(-3).map(p=>[p.name,p.width,p.height,p.picture,p.open]);
    return [tail,lastReads,TypeRPhotoshop.app.docs.map(d=>d.name)];
  }),[[["038.psb",123,281,null,false],["039.psb",123,281,null,false],["040.psd",512,817,null,false]],["size"],["000.png"]]);
  assert.deepEqual(app.problems,[]);
});

test("Flow ignores unreadable archive headers and still rejects a bad member checksum",async t=>{
  const {app,work}=await fresh(t);
  const local=path.join(work.dir,"page.psd");
  sample(local,{w:173,h:227});
  const page=fs.readFileSync(local), invalid=Buffer.from(page.subarray(0,30));
  invalid.writeUInt32BE(0xffffffff,18);
  const items=[
    {name:"huge.psd",data:invalid},
    {name:"small.psd",data:page.subarray(0,15)},
    {name:"not.png",data:Buffer.alloc(64)},
    {name:"bad.psd",data:page,crc:1,descriptor:true},
    {name:"valid.psd",data:page,store:true},
  ];
  const file=fileOf(work,"zip");
  fs.writeFileSync(file,pack("zip",items));
  await app.pick(file);
  const values=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker();
    const meta=await TypeRDesktop.openSource(handle);
    const {entries}=await TypeRChapterArchive.open(meta,handle,/\.(?:psd|png)$/);
    const rows=await Promise.all(entries.map(async e=>{
      const size=await TypeRDesktop.pagePreview("size",e.handle);
      return [e.file.name,size?.estimated??null];
    }));
    const bad=entries.find(e=>e.file.name==="bad.psd");
    let refused=false;
    try{await TypeRDesktop.pagePreview("picture",bad.handle,null,80);}
    catch(e){refused=e.name;}
    return [Object.fromEntries(rows),refused];
  });
  assert.deepEqual(values,[{"huge.psd":null,"small.psd":null,"not.png":null,"bad.psd":[173,227],"valid.psd":[173,227]},"DataError"]);
  assert.deepEqual(app.problems,[]);
});
