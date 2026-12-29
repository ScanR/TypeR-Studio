"use strict";
// Use the original test scripts' page functions so both builds run the same
// brush presets, stroke counts, 400-layer file and pair of 62-layer saves.
const fs=require("node:fs");
const path=require("node:path");
function pagePng(){
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:860,height:1290});
  png.data.fill(255);
  for(let y=0;y<1290;y++)for(let x=0;x<860;x++){
    const u=x%215,v=y%322,i=(y*860+x)*4;
    if(u<6||v<7||((x+3*y)%19===0&&v<35+u/2))png.data.fill(12,i,i+3);
  }
  return PNG.sync.write(png).toString("base64");
}
function scanPng(){
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const width=2400,height=3500;
  const png=new PNG({width,height});
  const p=new Uint32Array(png.data.buffer,png.data.byteOffset,width*height);
  for(let y=0,d=0;y<height;y++)for(let x=0;x<width;x++){
    const v=x%701<3||y%617<3?0:y%617<310&&x%701<355?(x*17+y*103)%256:((x+3*y)%7<2?27:251);
    p[d++]=v*65793|0xff000000;
  }
  return PNG.sync.write(png,{colorType:0}).toString("base64");
}
function extract(file,start,end){
  const source=fs.readFileSync(path.resolve(__dirname,"../../../"+file),"utf8");
  const a=source.indexOf(start),b=source.indexOf(end,a);
  if(a<0||b<a)throw Error("Update the workload delimiters for "+file);
  return source.slice(a,b);
}
const psd=extract("scripts/bench-studio-psd.js","async () => {","\n    });\n  } finally")+"}";
// A 1 ms clock in WebKit would round most of the original batches to
// 0 ms or 1 ms. Use the same larger batches on both systems.
const studioSource=extract("scripts/bench-studio.js","async count => {","}, count);")+"}";
const studio=studioSource.replace("const times = [];","batch*=8;const times = [];");
if(studio===studioSource)throw Error("Missing layer benchmark batch");
const brush=extract("scripts/bench-brush.js","async function measure(scenario)","\nasync function main");
const toneSource=extract("web/photoshop.js","  const matchTones =","  const restoreDetail =");
async function detail(source,make){
  const {part,page,mask}=make({w:1088,h:1496,mode:"color",pitch:5.72,angle:17,ink:true});
  const t=performance.now();
  let result;
  if(TypeRDesktop.matchTones){
    if(!await TypeRDesktop.matchTones(part,page,mask,true,true,null,true))throw Error("Missing detail");
    result=part.data;
  }else{
    const js="onmessage=({data:[part,page,mask]})=>{const {data:d,width:w,height:h}=part;matchTones(d,page,mask,w,h);keepGrayscale(d,page,mask,w,h);restoreDetail(d,page,mask,w,h);postMessage(d,[d.buffer]);}";
    const url=URL.createObjectURL(new Blob([source,"\n",js],{type:"text/javascript"}));
    const worker=new Worker(url);URL.revokeObjectURL(url);
    try{
      result=await new Promise((resolve,reject)=>{
        worker.onmessage=e=>resolve(e.data);
        worker.onerror=e=>reject(Error(e.message));
        worker.postMessage([part,page,mask]);
      });
    }finally{worker.terminate();}
  }
  const ms=performance.now()-t;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",result)),x=>x.toString(16).padStart(2,"0")).join("");
  return {ms,hash};
}
async function filters(kind){
  const start=performance.now.bind(performance);
  const w=1600,h=2100,seed0=123461;
  let seed=seed0;
  const pixels=new Uint8ClampedArray(w*h*4);
  for(let i=0;i<pixels.length;i+=4){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels[i]=seed&255;pixels[i+1]=seed>>>12&255;pixels[i+2]=seed>>>24;pixels[i+3]=255;
  }
  // The unsharp and median kernels have separate paths for grayscale
  // pages. Exercise both a dense screentone and ink with white margins.
  if(kind)for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=4*(y*w+x);
    const value=kind==="ink"&&(x%73>=19||y%103>=47)?255:pixels[i];
    pixels[i]=pixels[i+1]=pixels[i+2]=value;
  }
  const output={};
  for(const [mode,v] of [
    ["sharp",{radius:6,threshold:19,strength:121}],
    ["dust",{radius:4,threshold:17}],
    ["median",{radius:7}],
    ["deform",{matrix:[1.05,0.02,-0.05,0.01,.91,.2,.04,.05]}],
    ["channel",{channel:"rgb",inverse:true}],
  ]) {
    const input=new ImageData(pixels.slice(),w,h);
    const t=start();
    const worker=TypeRDesktop.createFilterWorker?.() || new Worker("studio-worker.js");
    const result=await new Promise((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);
      worker.onerror=e=>reject(new Error(e.message||"filter"));
      worker.postMessage({mode,v,pixels:input},[input.data.buffer]);
    });
    const ms=start()-t;
    worker.terminate();
    if(result.width!==w||result.height!==h)throw Error(mode);
    const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",result.data));
    output[mode]={ms,hash:Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("")};
  }
  return output;
}
async function tones(src){
  const width=1232,height=1312;
  const part=new ImageData(width,height),page=new Uint8ClampedArray(part.data.length);
  const mask=new Uint8ClampedArray(page.length);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=4*(y*width+x);
    const v=((x>>4)+(y>>3))%80+150;
    part.data[i]=v-18;part.data[i+1]=v-13;part.data[i+2]=v-10;part.data[i+3]=255;
    page[i]=page[i+1]=page[i+2]=v;page[i+3]=255;
    if(x>65&&y>65&&x<width-30&&y<height-100)mask[i+3]=255;
  }
  const start=performance.now();
  let result;
  if(TypeRDesktop.matchTones){
    if(!await TypeRDesktop.matchTones(part,page,mask,true,true))throw Error("Native tone pass failed");
    result=part;
  }else{
    const url=URL.createObjectURL(new Blob([src,"\nonmessage=({data:[part,p,m]})=>{const {data:d,width:w,height:h}=part;matchTones(d,p,m,w,h);keepGrayscale(d,p,m,w,h);postMessage(part,[d.buffer]);}"],{type:"text/javascript"}));
    const worker=new Worker(url);URL.revokeObjectURL(url);
    result=await new Promise((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);
      worker.onerror=e=>reject(Error(e.message));
      worker.postMessage([part,page,mask]);
    });
    worker.terminate();
  }
  const ms=performance.now()-start;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",result.data)),x=>x.toString(16).padStart(2,"0")).join("");
  return {ms,hash};
}
async function exporting(){
  const width=1600,height=2100;
  const canvas=Object.assign(document.createElement("canvas"),{width,height});
  const ctx=canvas.getContext("2d"),buf=ctx.createImageData(width,height);
  const pixel=new Uint32Array(buf.data.buffer);
  for(let i=0;i<pixel.length;i++){
    const val=(((i%width)>>3)*7+((i/width)>>4)*13)&255;
    pixel[i]=0xff000000|val*0x10101;
  }
  ctx.putImageData(buf,0,0);
  const output={};
  for(const type of ["png","jpeg","webp"]){
    const t0=performance.now(),mime="image/"+type;
    const native=await TypeRDesktop.encodeImage?.(canvas,mime,92);
    const original=native || (type==="webp"&&TypeRDesktop.encodeWebp?await TypeRDesktop.encodeWebp(canvas,.92):
      await new Promise(resolve=>canvas.toBlob(resolve,mime,.92)));
    if(original?.type!==mime)throw Error(type+" missing");
    const t1=performance.now();
    const encoded=native||type==="webp"?original:await TypeRPhotoshop.optimizeImage(original);
    const t2=performance.now();
    const decoded=await createImageBitmap(encoded);
    if(decoded.width!==width||decoded.height!==height)throw Error(type+" dimensions");
    decoded.close();
    output[type]={ms:t2-t0,encodeMs:t1-t0,original:original.size,bytes:encoded.size};
  }
  return output;
}
async function fonts(){
  const t0=performance.now();
  const first=await window.queryLocalFonts();
  const t1=performance.now();
  const second=await window.queryLocalFonts();
  if(!first.length||!second.length)throw Error("No local fonts");
  return {ms:t1-t0,again:performance.now()-t1,count:first.length,repeat:second.length};
}
async function fontRefresh(){
  const catalogue=async()=>(await window.queryLocalFonts()).map(f=>
    JSON.stringify([f.postscriptName,f.family,f.style,f.fullName])).sort();
  const names=await catalogue();
  if(!names.length)throw Error("No local fonts");
  const elapsed=[];
  for(let i=0;i<7;i++){
    const start=performance.now();
    const result=await TypeRFonts.refreshInstalled();
    elapsed.push(performance.now()-start);
    if(result.added||result.found.length)throw Error("Installed fonts changed");
    const updated=await catalogue();
    if(updated.length!==names.length||updated.some((v,i)=>v!==names[i]))throw Error("Font list changed");
  }
  const bytes=new TextEncoder().encode(JSON.stringify(names));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms:elapsed.sort((a,b)=>a-b)[3],count:names.length,hash};
}
const retouch=require("./retouch.cjs");
module.exports={
  ...Object.fromEntries(["selection","inpaint","patch","align"].map(which=>[which,"("+retouch+")('"+which+"')"])),
  psd:"("+psd+")()",studio:"("+studio+")(400)",
  smart:"("+require("../tests/smart-filter.cjs")+")({benchmark:true})",
  channels:"("+require("./channels.cjs")+")("+require("../tests/channels.cjs")+")",
  brush:"("+brush+")('history')",preset:"("+brush+")('preset')",
  sparse:"("+require("./sparse.cjs")+")()",
  liveBrush:"("+require("./live-brush.cjs")+")()",
  composite:"("+require("./composite.cjs")+")()",
  blur:require("./blur.cjs"),
  detection:"("+require("./detection.cjs")+")("+require("../tests/textmask-fixture.cjs")+")",
  clean:"("+require("./clean.cjs")+")("+require("../tests/clean-fixture.cjs")+")",
  folders:"("+require("./folders.cjs")+")()",
  drop:"("+require("./drop.cjs")+")()",
  revisions:require("./revisions.cjs"),
  links:require("./links.cjs"),
  stems:require("./stems.cjs"),
  metadata:require("./metadata.cjs"),
  packets:require("./packets.cjs"),
  contours:require("./contours.cjs"),
  script:require("./script.cjs"),
  manual:require("./manual.cjs"),
  frames:require("./frames.cjs"),
  captions:require("./captions.cjs"),
  edits:require("./edits.cjs"),
  history:require("./history.cjs"),
  actions:require("./actions.cjs"),
  hit:"("+require("./hit.cjs")+")()",
  rooms:"("+require("./rooms.cjs")+")()",
  stylus:require("./stylus.cjs"),
  screen:require("./screen.cjs"),
  paragraph:require("./paragraph.cjs"),
  layers:require("./layers.cjs"),
  localLayers:require("./local-layers.cjs"),
  bounds:require("./bounds.cjs"),
  imported:require("./import-layers.cjs"),
  decoded:require("./decoded.cjs"),
  get hyphen(){return require("./hyphen.cjs");},
  get catalog(){return require("./catalog.cjs");},
  get materials(){return require("./materials.cjs");},
  get clip(){return require("./clip.cjs").script;},
  spreads:"("+require("./spreads.cjs")+")("+JSON.stringify(require("../tests/indesign-spreads.cjs").build({spreads:12,columns:20,art:false,linked:false}).toString("base64"))+")",
  layout:"("+require("./layout.cjs")+")("+JSON.stringify(pagePng())+")",
  paper:"("+require("./paper.cjs")+")("+require("../tests/paper-fixture.cjs")+")",
  ground:"("+require("./ground.cjs")+")("+JSON.stringify(extract("web/photoshop.js","  const mul3 =","  const matchLevels ="))+")",
  stencil:"("+require("./stencil.cjs")+")("+require("../tests/rings-fixture.cjs")+")",
  rings:"("+require("./rings.cjs")+")("+require("../tests/rings-fixture.cjs")+")",
  range:"("+require("./range.cjs")+")("+require("../tests/range-fixture.cjs")+")",
  asian:"("+require("./asian.cjs")+")("+require("../tests/asian-fixture.cjs")+")",
  feather:"("+require("./feather.cjs")+")()",
  denseFeather:"("+require("./feather.cjs")+")(true)",
  contrast:"("+require("../tests/contrast.cjs")+")({iterations:36,detail:256})",
  vectors:"("+require("../tests/vector-render.cjs")+")("+JSON.stringify({factory:String(require("../tests/vectors.cjs").vectors),stress:8,repeat:2})+")",
  upscaled:"("+require("./upscaled.cjs")+")()",
  upscaler:"("+require("../tests/tile-io.cjs")+")({benchmark:true})",
  vision:"("+require("./vision.cjs")+")("+require("../tests/prediction.cjs")+")",
  pen:"("+require("./pen.cjs")+")("+require("../tests/pen-fixture.cjs")+")",
  outline:"("+require("./outline.cjs")+")()",
  round:"("+require("./round.cjs")+")()",
  get resizeFile(){return "("+require("./scan-size.cjs")+")("+JSON.stringify(scanPng())+")";},
  scale:"("+require("./scale.cjs")+")()",
  transform:"("+require("./transform.cjs")+")()",
  drag:"("+require("./transform.cjs")+")(true)",
  sfx:"("+require("./sfx.cjs")+")("+require("../tests/sfx-fixture.cjs")+")",
  textblock:'('+require("../tests/psd-type.cjs").exercise+')('+JSON.stringify({mode:"benchmark",count:240,size:160,repetitions:2})+')',
  typography:"("+require("./typography.cjs")+")()",
  columns:"("+require("./columns.cjs")+")("+JSON.stringify(process.platform)+")",
  lettering:"("+require("./lettering.cjs")+")("+require("../tests/lettering-fixture.cjs")+")",
  styles:"("+require("./styles.cjs")+")("+require("../tests/styles-fixture.cjs")+")",
  warp:"("+require("./warp.cjs")+")()",
  healing:"("+require("./healing.cjs")+")("+require("../tests/healing-fixture.cjs")+")",
  paint:"("+require("./paint.cjs")+")("+require("../tests/retouch-fixture.cjs")+")",
  bubbles:"("+require("./bubbles.cjs")+")("+require("../tests/bubble-fixture.cjs")+")",
  perspective:"("+require("./perspective.cjs")+")("+require("../tests/perspective-fixture.cjs")+")",
  fixer:"("+require("./fixer.cjs")+")()",
  levels:"("+require("./levels.cjs")+")("+require("../tests/levels-fixture.cjs")+")",
  filters:"("+filters+")()",grayFilters:"("+filters+")('gray')",inkFilters:"("+filters+")('ink')",
  export:"("+exporting+")()",fonts:"("+fonts+")()",fontRefresh:"("+fontRefresh+")()",
  detail:"("+detail+")("+JSON.stringify(extract("web/photoshop.js","  const matchTones =","  const restoreSolidBackgrounds ="))+","+require("../tests/detail-fixture.cjs")+")",
  tones:"("+tones+")("+JSON.stringify(toneSource)+")",
};
