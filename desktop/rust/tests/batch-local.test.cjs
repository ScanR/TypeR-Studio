"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {sample}=require("./psd-fixture.cjs");
const {prepare}=require("./chapter.cjs");
const batch=require("./batch-local.cjs");
test("Batch Save keeps untouched Photoshop files and writes edited pixels",async t=>{
  const w=workspace(),app=await launch(w);
  t.after(async()=>{try{await app.close();}finally{w.remove();}});
  const root=path.join(w.dir,"chapter");
  fs.mkdirSync(root);
  await prepare(app,"rust",root);
  for(const name of ["01.psd","02.psb"]){
    sample(path.join(root,name),{w:901,h:711,mode:3,big:name.endsWith("b")});
  }
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:767,height:736});
  for(let i=0;i<png.data.length;i++)png.data[i]=i%4===3?255:(i*17&255);
  fs.writeFileSync(path.join(root,"03.png"),PNG.sync.write(png));
  const result=await app.evaluate(batch,{watch:true},30000);
  assert.deepEqual([result.copied,result.encoded,result.files,result.replace],[2,1,3,false]);
  const out=path.join(root,"PSD");
  for(const name of ["01.psd","02.psb"]){
    assert.ok(fs.readFileSync(path.join(root,name)).equals(fs.readFileSync(path.join(out,name))));
    assert.notEqual(fs.statSync(path.join(root,name)).ino,fs.statSync(path.join(out,name)).ino);
  }
  const read=await app.evaluate(async()=>{
    const dest=await benchDirectory.getDirectoryHandle("PSD");
    const file=await dest.getFileHandle("03.psd");
    const lib=await TypeRPSD.library();
    const root=lib.readPsd(await (await file.getFile()).arrayBuffer(),{useRawData:true,skipThumbnail:true,skipCompositeImageData:true});
    const ink=lib.getLayerImageData(root.children[0]);
    return [root.width,root.height,ink.data.findIndex((v,i)=>v!==(i%4===3?255:(i*17&255)))];
  });
  assert.deepEqual(read,[767,736,-1]);
  await t.test("the destination can change independently and a replaced source invalidates an old grant",async()=>{
    fs.writeFileSync(path.join(out,"01.psd"),"replacement");
    assert.equal(fs.readFileSync(path.join(root,"01.psd")).subarray(0,4).toString(),"8BPS");
    await app.evaluate(async()=>{
      window.oldSource=await TypeRDesktop.openSource(await benchDirectory.getFileHandle("01.psd"));
      const target=await benchDirectory.getDirectoryHandle("PSD");
      window.dest=await target.getFileHandle("01.psd");
    });
    fs.renameSync(path.join(root,"01.psd"),path.join(root,"moved.psd"));
    sample(path.join(root,"01.psd"),{w:902,h:701,mode:3});
    assert.equal(await app.evaluate(()=>TypeRDesktop.copyPsd(oldSource,dest).then(()=>false,e=>e.name)),"NotReadableError");
    assert.equal(fs.readFileSync(path.join(out,"01.psd"),"utf8"),"replacement");
    assert.deepEqual(fs.readdirSync(out).sort(),["01.psd","02.psb","03.psd"]);
  });
  await t.test("copying over the source and rejecting a mismatched extension",async()=>{
    const original=fs.readFileSync(path.join(root,"01.psd"));
    const answer=await app.evaluate(async()=>{
      const dest=await benchDirectory.getFileHandle("01.psd");
      const source=await TypeRDesktop.openSource(dest);
      const refused=await TypeRDesktop.copyPsd(source,await benchDirectory.getFileHandle("02.psb"));
      const ok=await TypeRDesktop.copyPsd(source,dest);
      return [refused,ok];
    });
    assert.deepEqual(answer,[false,true]);
    assert.ok(fs.readFileSync(path.join(root,"01.psd")).equals(original));
  });
  assert.deepEqual(app.problems,[]);
});
