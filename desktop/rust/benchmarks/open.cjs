"use strict";
// Include getFile, layered decoding, restoring canvases and activation of
// the editable page. Use the same on-disk samples for both engines.
const {start,workspace,monitor,wait}=require("./common.cjs");
const {prepare}=require("../tests/chapter.cjs");
const {layered}=require("../tests/psd-fixture.cjs");
const tiff=require("../tests/tiff-fixture.cjs");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const runs=Number(process.argv[2]||3),report=path.resolve(process.argv[3]||"reports/open.json");
const names=["rle","zip","raw","predict","strip","tile"];
const filename=name=>name+(name==="strip"||name==="tile"?".tiff":".psd");
const w=1800,h=2400;
async function load(label){
  const desk=TypeRDesktop,PS=TypeRPhotoshop;
  if(label==="reference"){desk.psdReader=null;desk.createPsdWorker=null;}
  if(label==="rust"&&!desk.psdReader)throw Error("Old Rust build without layer reader");
  const output={};
  for(const name of ["rle","zip","raw","predict","strip","tile"]){
    const tiff=name==="strip"||name==="tile";
    const fileName=name+(tiff?".tiff":".psd");
    const target=await benchDirectory.getFileHandle(fileName);
    const start=performance.now();
    const file=await (desk.openSource?.(target)||target.getFile());
    const fetched=performance.now();
    await TypeRApp.openFiles([{handle:target,file}]);
    const opened=performance.now();
    const doc=PS.app.doc;
    if(!doc||doc.name!==fileName)throw Error("Open "+name);
    const layer=tiff?doc.state.layers[0]:doc.state.layers.find(l=>l.name==="Ink");
    if(!layer)throw Error("Layer missing");
    const raster=PS.visualOf(layer,doc);
    const pixels=raster.canvas.getContext("2d").getImageData(0,0,raster.canvas.width,raster.canvas.height).data;
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",pixels)),v=>v.toString(16).padStart(2,"0")).join("");
    output[name]={fetchMs:fetched-start,ms:opened-start,hash,dimensions:[doc.width,doc.height],bytes:file.size};
    PS.ops.closeDoc(doc);
    await new Promise(resolve=>requestAnimationFrame(resolve));
  }
  return output;
}
async function run(name,index,model){
  const temp=workspace();
  let app,stop;
  try{
    const folder=path.join(temp.dir,"chapter");
    fs.mkdirSync(folder);
    for(const format of names)fs.linkSync(path.join(model,filename(format)),path.join(folder,filename(format)));
    app=await start(name==="reference"?"rust":name,temp.profile);
    await prepare(app,name==="reference"?"rust":name,folder);
    await wait(1000);
    const mem=app.memory();
    if(mem.processes.some(p=>p.uncertain)||mem.processes.length<4)throw Error("Invalid sample, check process ownership");
    stop=await monitor(mem.processes.map(p=>p.pid));
    const output=await app.evaluate(load,name,60000);
    const profile=await stop();stop=null;
    const final=app.memory();
    for(const key of names)assert.deepEqual(output[key].dimensions,[w,h]);
    return {name,index,output,baselineMiB:mem.physical/1048576,peakMiB:profile.peak/1048576,
      cpuMs:(final.cpu_ns-mem.cpu_ns)/1e6,errors:app.problems};
  }finally{try{if(stop)await stop();if(app)await app.close();}finally{temp.remove();}}
}
(async()=>{
  const samples=[],source=workspace();
  try{
    for(const [name,compression] of Object.entries({rle:1,zip:2,raw:0,predict:3})){
      fs.writeFileSync(path.join(source.dir,name+".psd"),layered({w,h,mode:3,depth:8,compression,flat:compression!==0,alpha:false}));
    }
    fs.writeFileSync(path.join(source.dir,"strip.tiff"),tiff({w,h,step:128,predict:true}));
    fs.writeFileSync(path.join(source.dir,"tile.tiff"),tiff({w,h,step:256,tiled:true,depth:16,planar:true,big:true}));
    const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
    fs.mkdirSync(path.dirname(report),{recursive:true});
    for(let i=0;i<runs;i++)for(const name of i%2?[...targets].reverse():targets){
      const data=await run(name,i,source.dir);samples.push(data);
      console.log(name,i,"ms",names.map(key=>Math.round(data.output[key].ms)),Math.round(data.peakMiB)+" MiB");
      fs.writeFileSync(report,JSON.stringify({samples},null,2)+"\n");
    }
    for(const key of names)assert.equal(new Set(samples.map(sample=>sample.output[key].hash)).size,1,"Layer pixels differ for "+key);
  }finally{source.remove();}
})().catch(error=>{console.error(error);process.exitCode=1;});
