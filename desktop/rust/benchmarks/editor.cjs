"use strict";
const path=require("node:path");
const fs=require("node:fs");
const {start,workspace,wait,monitor,finish}=require("./common.cjs");
const workloads=require("./workloads.cjs");
const runs=Number(process.argv[2]||3);
const report=path.resolve(process.argv[3]||"reports/editor.json");
const cases=process.argv.length>4?process.argv.slice(4):Object.keys(workloads);
const targets=process.env.TYPER_BENCH_TARGETS?.split(",")||["electron","rust"];
const totals=[];
const meta={cpus:require("node:os").cpus()[0].model,arch:process.arch,os:require("node:os").release()};
async function measure(name,task,index) {
  const temp=workspace();
  let app,stop;
  try{
    app=await start(name,temp.profile);
    // Graphics drivers release their start-up memory within two seconds.
    await wait(2300);
    const mem=app.memory();
    stop=await monitor(mem.processes.map(p=>p.pid));
    const result=await app.evaluate(workloads[task],null,150000);
    const profile=await stop();stop=null;
    const final=app.memory();
    if(task==="clip")result.hash=await require("./clip.cjs").verify(app);
    return {name,task,index,result,baselineMiB:mem.physical/1048576,
      peakMiB:profile.peak/1048576,deltaMiB:(profile.peak-mem.physical)/1048576,samples:profile.count,parts:profile.parts?.map(n=>Math.round(n/1048576)),
      cpuMs:(final.cpu_ns-mem.cpu_ns)/1e6,helpers:mem.processes.map(p=>p.name),
      errors:app.problems};
  }finally{await finish(temp,app,stop);}
}
(async()=>{
  fs.mkdirSync(path.dirname(report),{recursive:true});
  for(const task of cases) if(!workloads[task])throw Error("Unknown case "+task);
  for(let i=0;i<runs;i++)for(const task of cases){
    for(const name of i%2?[...targets].reverse():targets) {
      try {
        const sample=await measure(name,task,i);
        console.log(task,name,i,Math.round(sample.peakMiB)+"MiB",JSON.stringify(sample.result));
        totals.push(sample);
      }catch(error){
        console.error(task,name,i,String(error).slice(0,200));
        totals.push({task,name,index:i,error:String(error)});
        process.exitCode=1;
      }
      fs.writeFileSync(report,JSON.stringify({meta,samples:totals},null,2)+"\n");
    }
  }
  if(totals.some(o=>o.errors?.length))throw Error("Page errors recorded in "+report);
  const sparse=totals.filter(o=>o.task==="sparse"&&o.result);
  for(const {name,result}of sparse){
    const ref=sparse.find(o=>o.name===name).result;
    if(ref.hash!==result.hash||!result.hash||Math.abs(sparse[0].result.mass-result.mass)>result.mass*.005||
       (name==="rust"&&result.firstDifference!==-1))throw Error("Stroke checkpoint changed for "+name);
  }
  const contours=totals.filter(o=>o.task==="contours"&&o.result).map(o=>o.result);
  for(const item of contours.slice(1)){
    const first=contours[0];
    if(item.count!==first.count||Math.abs(item.length-first.length)>.03||
       Math.abs(item.ink-first.ink)>first.ink*.01)throw Error("Stroke coverage changed");
  }
  const columns=totals.filter(o=>o.task==="columns"&&o.result).map(o=>o.result);
  for(const item of columns.slice(1)){
    const first=columns[0];
    if(item.glyphs!==first.glyphs||Math.abs(item.length-first.length)>.01||
       Math.abs(item.coverage-first.coverage)>first.coverage*.006)throw Error("Vertical text changed");
  }
  const effects=totals.filter(o=>o.task==="sfx"&&o.result).map(o=>o.result);
  for(const out of effects.slice(1))for(const [k,ref]of Object.entries(effects[0])){
    const run=out[k];
    if(ref.points!==run.points||ref.count!==run.count||Math.abs(ref.checksum-run.checksum)>0.001)
      throw Error("Letter placement changed for "+k);
  }
  const long=totals.filter(o=>o.task==="liveBrush"&&o.result);
  for(const {name,result}of long){
    const previous=long.find(o=>o.name===name).result;
    for(const [k,ref]of Object.entries(long[0].result)){
      const sample=result[k];
      if(!(sample.mass>0)||Math.abs(sample.mass-ref.mass)>ref.mass*.001||
          !sample.hash||!sample.previews||sample.hash!==previous[k].hash||sample.previews!==previous[k].previews)
        throw Error("Long brush stroke or preview changed for "+name+" "+k);
    }
  }
  const strokes=totals.filter(o=>o.task==="round"&&o.result).map(o=>o.result);
  for(const out of strokes.slice(1))for(const [k,ref]of Object.entries(strokes[0])){
    if(Math.abs(out[k].mass-ref.mass)>ref.mass*.005)throw Error("Round brush coverage changed for "+k);
  }
  const heights=totals.filter(o=>o.task==="stems"&&o.result).map(o=>o.result.records.flat());
  for(const entry of heights)if(!entry.length||entry.length!==heights[0].length||
    entry.some((v,i)=>!Number.isFinite(v)||Math.abs(v-heights[0][i])>.00016))throw Error("Cap height or stem width changed");
  const scans=totals.filter(o=>o.task==="resizeFile"&&o.result).map(o=>o.result.ink);
  if(scans.some(ink=>!(ink>0)||Math.abs(ink-scans[0])>scans[0]*.0001))throw Error("Resized scan changed");
  const decoded=totals.filter(o=>o.task==="decoded"&&o.result);
  for(const sample of decoded)for(const [kind,layer]of Object.entries(sample.result)){
    if(layer.hash!==decoded[0].result[kind].hash||layer.bytes!==decoded[0].result[kind].bytes||
        (sample.name==="rust"&&layer.accelerated!==4))throw Error("Worker channel decode changed for "+kind);
  }
  const imported=totals.filter(o=>o.task==="imported"&&o.result).map(o=>o.result);
  for(const item of imported)for(const run of [item.first,item.second]){
    const ref=imported[0];
    if(item.bytes!==ref.bytes||run.max>1||Math.abs(run.ink-ref.first.ink)>ref.first.ink*.00001)
      throw Error("Imported page changed");
  }
  const stacks=totals.filter(o=>o.task==="layers"&&o.result).map(o=>o.result);
  for(const out of stacks.slice(1))for(const [k,ref]of Object.entries(stacks[0])){
    const img=out[k];
    if(img.max>1||img.firstDelta>1||Math.abs(img.energy-ref.energy)>ref.energy*.00001||
       Math.abs(img.previewInk-ref.previewInk)>ref.previewInk*.00002||
       ((k==="normal"||k==="multiply")&&img.digest!==ref.digest))throw Error("Blended page changed for "+k);
  }
  const patches=totals.filter(o=>o.task==="localLayers"&&o.result);
  for(const sample of patches){
    const same=patches.find(o=>o.name===sample.name).result;
    let count=0;
    for(const [name,ref]of Object.entries(patches[0].result)){
      const row=sample.result[name];
      count+=row.count;
      if(row.digest!==same[name].digest||row.count!==ref.count||
         Math.abs(row.ink-ref.ink)>ref.ink*.00002||Math.abs(row.energy-ref.energy)>ref.energy*.00001)
        throw Error("Local layer preview changed for "+name);
    }
    if(count!==210)throw Error("Incomplete local layer previews");
  }
  // WebKit and Chromium rasterize text differently. Within one renderer
  // the complete image and the image after editing must both be stable.
  const captions=totals.filter(o=>o.task==="captions"&&o.result);
  for(const {name,result}of captions){
    const ref=captions.find(o=>o.name===name).result;
    if(!result.hash||!result.edited||result.hash!==ref.hash||result.edited!==ref.edited)
      throw Error("Inconsistent page of captions in "+name);
  }
  const bounds=totals.filter(o=>o.task==="bounds"&&o.result).map(o=>o.result);
  for(const sample of bounds)for(const [kind,row]of Object.entries(sample)){
    if(!row.extents||row.extents!==bounds[0][kind].extents)throw Error("Transform handles differ for "+kind);
  }
  const transforms=totals.filter(o=>["transform","drag"].includes(o.task)&&o.result).map(o=>o.result);
  for(const item of transforms.slice(1))for(const [k,ref]of Object.entries(transforms[0])){
    const img=item[k];
    // Each pixel is checked in tests/rim.test.cjs. Associated colours of a
    // translucent noise are rounded a tenth of a level apart on average.
    if(img.box.join()!==ref.box.join()||Math.abs(img.ink-ref.ink)>ref.ink*.0006||
       (k==="quarterTurn"&&img.hash!==ref.hash))throw Error("Free Transform changed for "+k);
  }
  const sizes=totals.filter(o=>o.task==="scale"&&o.result).map(o=>o.result);
  for(const out of sizes.slice(1))for(const [k,ref]of Object.entries(sizes[0])){
    const img=out[k];
    // tests/rim.test.cjs checks each pixel against the kernel.
    if(img.width!==ref.width||img.height!==ref.height||Math.abs(img.ink-ref.ink)>ref.ink*0.0001)throw Error("Resized picture changed for "+k);
  }
  for(const task of ["feather","denseFeather"]){
    const cases=totals.filter(o=>o.task===task&&o.result);
    const reference=cases[0]?.result;
    const seen=new Map();
    for(const {name,result}of cases){
      if(reference.length!==result.length||reference.some((row,i)=>row.size!==result[i].size
        ||Math.abs(row.sum-result[i].sum)>row.sum*.001||Math.abs(row.selected-result[i].selected)>row.selected*.003)){
        throw Error("Feathered region changed in "+task);
      }
      if(task==="denseFeather"){
        const hashes=result.map(row=>row.hash);
        const previous=seen.get(name);
        if(hashes.length!==10||hashes.some((hash,i)=>!hash||previous&&hash!==previous[i])){
          throw Error("Unstable contour in "+name);
        }
        seen.set(name,hashes);
      }
    }
  }
  const grouped=new Set(["smart","filters","grayFilters","inkFilters","composite","blur","paint","styles","range","clean"]);
  for(const task of ["packets","metadata","revisions","links","script","manual","frames","fontRefresh","edits","actions","history","drop","folders","smart","contrast","vectors","clip","upscaled","upscaler","channels","spreads","textblock","asian","vision","pen","hyphen","paragraph","screen","stylus","catalog","hit","materials","layout","paper","ground","stencil","levels","fixer","filters","grayFilters","inkFilters","composite","blur","tones","detail","selection","patch","inpaint","healing","warp","align","bubbles","paint","styles","lettering","detection","range","rings","rooms","clean","outline"]){
    const unique=new Set(totals.filter(o=>o.task===task&&o.result).map(({result})=>{
      const keys=grouped.has(task)?Object.keys(result).sort():[""];
      return JSON.stringify(keys.map(key=>{
        const hash=(key?result[key]:result).hash;
        if(hash==null||hash==="")throw Error("Missing fingerprint in "+task+" "+key);
        return [key,hash];
      }));
    }));
    if(unique.size>1)throw Error("Fingerprint mismatch in "+task);
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
