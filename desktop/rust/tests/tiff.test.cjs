"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const makeTiff=require("./tiff-fixture.cjs");
test("TIFF strips, tiles, predictor, orientation and masks",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,"tiff-raw.js"),'importScripts("tiff.js");onmessage=async({data:f})=>{try{const {image,resolution,hasAlpha}=await TypeRTiff.decode(f);postMessage({image,resolution,hasAlpha},[image.data.buffer]);}catch(e){postMessage({error:String(e)});}};');
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(()=>{
    const worker=new Worker("tiff-raw.js");
    window.tiff=async()=>{
      const [handle]=await showOpenFilePicker(),file=await handle.getFile();
      const native=await TypeRDesktop.readTiff(file);
      if(!native)throw Error("Unsupported native TIFF");
      const js=await new Promise((ok,no)=>{
        worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data);
        worker.onerror=e=>no(Error(e.message));
        worker.postMessage(file);
      });
      const {size}=await TypeRDesktop.pagePreview("size",handle);
      const {data,width,height}=js.image;
      const at=data.findIndex((v,i)=>native.image.data[i]!==v);
      return {
        at,dim:size.join(",")===width+","+height&&native.width===width&&native.height===height,
        dpi:(js.resolution||0)===native.resolution,alpha:js.hasAlpha===native.hasAlpha,
        ...at===-1?{}:{expected:data[at],actual:native.image.data[at],diff:data.reduce((n,v,i)=>n+(v!==native.image.data[i]),0)}
      };
    };
  });
  const fixtures=[{photo:0,depth:1},{photo:1,depth:1,compression:32773,tiled:true},
    {photo:3,tiled:true,big:true},{photo:3,compression:1,predict:false},{photo:0,depth:16,alpha:1},
    {photo:1,depth:16,alpha:2,extra:true,planar:true,big:true},{photo:2,compression:1,alpha:0,extra:true,predict:false},
    {photo:5,depth:16,compression:32946,predict:true},{photo:5,depth:8,planar:true,tiled:true},
    {photo:0,depth:8,big:true,w:1,h:17},{photo:2,w:33,h:1,alpha:2},
    {w:1174,h:818,depth:16,planar:true,tiled:false,orientation:7,alpha:2,step:128}];
  for(let i=1;i<=8;i++)for(const big of [false,true])fixtures.push({
    orientation:i,big,planar:i%3===0,tiled:!!(i%2),alpha:i%3,extra:i%4===0,depth:big?16:8,preview:i%4===2,compression:[1,8,32773][i%3]
  });
  const orig=fs.readFileSync(path.join(__dirname,"../../../scripts/test-tiff.js"),"utf8");
  const fixture=Function(orig.slice(orig.indexOf("function fixture"),orig.indexOf("async function run"))+";return fixture;")();
  fixtures.push({lzw:true},{g4:true});
  for(const [i,opts]of fixtures.entries())await t.test(JSON.stringify(opts),async()=>{
    const file=path.join(work.dir,i+".tif");
    const bytes=opts.lzw?Buffer.from(fixture(5,[128,0,0,32,32,24,16,11,1])):opts.g4?Buffer.from(fixture(4,[10,130,80,1,0,16])):makeTiff(opts);
    fs.writeFileSync(file,bytes);
    await app.pick(file);
    const result=await app.evaluate(()=>tiff());
    assert.deepEqual(result,{at:-1,dim:true,dpi:true,alpha:true});
  });
  await t.test("Flow and Open File skip a sparse private tail beyond the 32-bit boundary",async()=>{
    const file=path.join(work.dir,"ink.tiff");
    fs.writeFileSync(file,makeTiff({w:41,h:85,alpha:2,preview:true,orientation:6}));
    fs.truncateSync(file,5*2**30);
    await app.pick(file);
    const result=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      handle.getFile=()=>{throw new Error("Cannot buffer 5 GiB");};
      const meta=await TypeRDesktop.openSource(handle);
      const {tiff}=await TypeRDesktop.pagePreview("picture",handle);
      const w=new Worker("flow-worker.js");
      const size=await new Promise((ok,no)=>{
        w.onmessage=({data})=>{
          if(data.ready)w.postMessage({id:1,ask:"picture",file:tiff,longest:29},[tiff.data.buffer]);
          else if(data.error)no(Error(data.error));
          else {ok([data.width,data.height,data.bitmap.width,data.bitmap.height]);data.bitmap.close();}
        };
        w.onerror=e=>no(Error(e.message));
      });
      w.terminate();
      await TypeRApp.openFiles([{file:meta,handle}]);
      const {doc}=TypeRPhotoshop.app;
      return [doc.width,doc.height,doc.name,...size,meta.metadataOnly,meta.size];
    });
    assert.deepEqual(result,[85,41,"ink.tiff",85,41,29,14,true,5*2**30]);
  });
  await t.test("Detached TIFF keeps the original worker for unsupported layouts",async()=>{
    const file=path.join(work.dir,"original.tif");
    fs.writeFileSync(file,makeTiff({w:46,h:27,alpha:0}));
    await app.pick(file);
    const result=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const f=await TypeRDesktop.openSource(handle);
      const old=TypeRDesktop.readTiff;
      try{
        TypeRDesktop.readTiff=null;
        const read=await TypeRPhotoshop.decodeTiff(f);
        const size=[read.width,read.height];read.bitmap.width=0;
        return size;
      }finally{TypeRDesktop.readTiff=old;}
    });
    assert.deepEqual(result,[46,27]);
  });
  assert.deepEqual(app.problems,[]);
});
