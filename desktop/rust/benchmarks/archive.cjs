"use strict";
// Actual app and file handles. All pages are valid, independently readable
// PSD and PNG files. The test archive lives only in the temporary profile.
const {start,workspace,wait,monitor}=require("./common.cjs");
const {prepare}=require("../tests/chapter.cjs");
const {archive}=require("../tests/zip-fixture.cjs");
const {sample}=require("../tests/psd-fixture.cjs");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/archive.json");
const pages=24,rar=process.argv.includes("--rar");
function fixtures(work){
  const folder=path.join(work.dir,"chapter");
  fs.mkdirSync(folder);
  const target=path.join(folder,rar?"pages.rar":"pages.zip");
  const file=path.join(work.dir,"sample.psd");
  sample(file,{w:1024,h:1536});
  const data=fs.readFileSync(file);
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:320,height:480});
  png.data.fill(255);
  const entries=[{name:"000.png",data:PNG.sync.write(png),descriptor:true}];
  for(let i=1;i<pages;i++)entries.push({name:String(i).padStart(3,"0")+".psd",data,store:true});
  const a=rar?{bytes:require("../tests/rar-fixture.cjs").rar5(entries)}:archive(entries);
  fs.writeFileSync(target,a.bytes);
  return {folder,target,bytes:a.bytes.length};
}
async function loadBook(rar){
  const target=await benchDirectory.getFileHandle(rar?"pages.rar":"pages.zip");
  const t0=performance.now();
  const file=await (TypeRDesktop.openSource?.(target)||target.getFile());
  await TypeRApp.openFiles([{file,handle:target}]);
  const ms=performance.now()-t0;
  const {app,ops}=TypeRPhotoshop;
  if(app.doc?.name!=="000.png"||!app.doc?.handle?.archive)throw Error("Chapter did not open");
  const first=TypeRApp.chapter().pages;
  const start=performance.now();
  const content=await TypeRApp.chapterFile(TypeRApp.chapterPage("web-file://"+first.at(-1).name));
  const body=await content.arrayBuffer();
  const readMs=performance.now()-start;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",body)),x=>x.toString(16).padStart(2,"0")).join("");
  return {ms,readMs,hash,pages:first.length};
}
async function writeBook(){
  const {app,ops}=TypeRPhotoshop;
  ops.newText(120,100,"Layer");
  const start=performance.now();
  if(!await TypeRApp.save(app.doc))throw Error("Cannot save");
  const ms=performance.now()-start;
  if(app.doc.name!=="000.psd"||TypeRPhotoshop.isDirty(app.doc))throw Error("Failed to save");
  return ms;
}
async function nextPage(n){
  const before=performance.now();
  await TypeRApp.goToPage(n);
  const ms=performance.now()-before;
  const {doc}=TypeRPhotoshop.app;
  if(doc.name!==String(n).padStart(3,"0")+".psd"||!doc.handle?.archive)throw Error("Page did not change");
  return ms;
}
async function pagePixels(){
  const {state}=TypeRPhotoshop.app.doc;
  const layer=state.layers.find(l=>l.bitmap||l.raw?.canvas);
  const canvas=layer?.bitmap||layer?.raw?.canvas;
  if(canvas?.width!==1024||canvas?.height!==1536)throw Error("Missing chapter pixels");
  const {data}=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height);
  // Canvas readback can round an unpremultiplied component differently.
  // Compare displayed colour and require every alpha to match.
  for(let i=0;i<data.length;i+=4){
    const a=data[i+3];
    for(let c=0;c<3;c++)data[i+c]=Math.round(data[i+c]*a/255);
  }
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),x=>x.toString(16).padStart(2,"0")).join("");
}
async function run(name,index){
  const tmp=workspace();let app,stop;
  try{
    const {folder,target,bytes}=fixtures(tmp);
    app=await start(name,tmp.profile);
    await prepare(app,name,folder);
    await wait(2300);
    const mem=app.memory();
    if(mem.processes.some(p=>p.uncertain)||mem.processes.length<4)throw Error("Invalid sample, check process ownership");
    stop=await monitor(mem.processes.map(p=>p.pid));
    const {ms,hash,pages:count,readMs}=await app.evaluate(loadBook,rar,90000);
    const open=await stop();stop=null;
    assert.equal(count,pages);
    const after=app.memory();
    stop=await monitor(after.processes.map(p=>p.pid));
    const saveMs=await app.evaluate(writeBook,null,90000);
    const write=await stop();stop=null;
    const final=app.memory();
    // Leave the original byte read, save and their memory windows intact.
    stop=await monitor(final.processes.map(p=>p.pid));
    const nextMs=await app.evaluate(nextPage,1,90000);
    const lastMs=await app.evaluate(nextPage,pages-1,90000);
    const turn=await stop();stop=null;
    const end=app.memory();
    const pageHash=await app.evaluate(pagePixels,null,30000);
    const {execFileSync}=require("node:child_process");
    const verify=rar?"unrar":"unzip";
    execFileSync(verify,rar?["t","-idq",target]:["-tq",target]);
    const psd=execFileSync(verify,rar?["p","-inul",target,"000.psd"]:["-p",target,"000.psd"]);
    assert.equal(psd.subarray(0,4).toString(),"8BPS");
    assert.deepEqual(app.problems,[]);
    return {name,index,format:rar?"rar":"zip",pages,bytes,openMs:ms,readMs,saveMs,hash,baselineMiB:mem.physical/1048576,
      importPeakMiB:open.peak/1048576,savePeakMiB:write.peak/1048576,
      nextMs,lastMs,pageHash,turnPeakMiB:turn.peak/1048576,cpuTurnMs:(end.cpu_ns-final.cpu_ns)/1e6,
      cpuOpenMs:(after.cpu_ns-mem.cpu_ns)/1e6,cpuSaveMs:(final.cpu_ns-after.cpu_ns)/1e6,errors:app.problems};
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{tmp.remove();}}
}
(async()=>{
  const samples=[];
  const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(let i=0;i<runs;i++)for(const name of i%2?[...targets].reverse():targets){
    try{
      const data=await run(name,i);console.log(JSON.stringify(data));samples.push(data);
    }catch(error){console.error(name,i,error);process.exitCode=1;}
    fs.writeFileSync(report,JSON.stringify({samples},null,2)+"\n");
  }
  assert.equal(new Set(samples.map(sample=>sample.hash)).size,1,"Archive members differ between applications");
  assert.equal(new Set(samples.map(sample=>sample.pageHash)).size,1,"Displayed archive pages differ between applications");
})().catch(error=>{console.error(error);process.exitCode=1;});
