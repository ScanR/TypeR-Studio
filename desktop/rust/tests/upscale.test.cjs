"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {launch,workspace}=require("./driver.cjs");
const models=require("../../src/upscale.json");

test("UpscaleR files, cancellation, ownership and model library",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  const out=path.join(work.dir,"output");
  fs.mkdirSync(out);
  const api=async(method,arg)=>page.evaluate(([method,arg])=>TypeRDesktop.upscale[method](arg),[method,arg]);
  const info=await api("status");
  assert.equal(info.ready,false);
  assert.equal(info.size,Object.values(models.files).reduce((n,f)=>n+f.size,0));
  assert.equal(info.download,models.packs.reduce((n,f)=>n+f.size,0));
  assert.equal(await api("output"),null);
  await page.pick(out);
  const {name,id}=await api("output");
  assert.equal(name,"output");assert.ok(id);
  const save=(name,token=id,invalid=false)=>page.evaluate(([id,name,invalid])=>TypeRDesktop.upscale.savePng(id,name,new Uint8Array(invalid ? [0,1] : [137,80,78,71,13,10,26,10,77])),[token,name,invalid]);
  await assert.rejects(save("../bad.png"),/Invalid PNG/);
  await assert.rejects(save("abc.png",id,true),/Invalid PNG/);
  await assert.rejects(save("abc.png","forged"),/No output folder/);
  const target=path.join(out,"page.png");
  fs.writeFileSync(target,"original");
  assert.equal(await save("page.png"),"page (2).png");
  assert.equal(await save("page.png"),"page (3).png");
  assert.equal(fs.readFileSync(target,"utf8"),"original");
  await api("closeOutput",id);
  await assert.rejects(save("page.png"),/No output folder/);
  const file=path.join(work.dir,"example.onnx");
  fs.writeFileSync(file,Buffer.from([1,2,3,4,5]));
  await page.pick(file);
  const added=await api("addModels");
  const key=crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.deepEqual(added.models,[{id:key,name:"example.onnx",size:5}]);
  assert.equal(added.selected,key);
  assert.deepEqual(await page.evaluate(async k=>Array.from(await TypeRDesktop.upscale.readModel(k)),key),[1,2,3,4,5]);
  await assert.rejects(api("readModel","example.onnx"),/Model/);
  await assert.rejects(api("loadTorch",key),/Model/);
  fs.writeFileSync(file,"forge");
  await assert.rejects(api("readModel",key),/SHA-256/);
  assert.deepEqual((await api("removeModel",key)).models,[]);
  assert.equal(fs.readFileSync(file,"utf8"),"forge");
  await assert.rejects(api("read","../outside"),/Unknown model/);
  await assert.rejects(page.evaluate(()=>TypeRDesktop.upscale.cudaTile({width:33,height:17,bytes:new Uint8Array(4)})),/CUDA tile/);
  await page.pick(out);
  const dest=(await api("choose")).dir;
  assert.equal(fs.realpathSync(out),path.dirname(dest));
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest,"keep.txt"),"untouched");
  const weight=path.join(dest,models.files.color.name);
  if(process.platform!=="win32"){
    fs.symlinkSync(file,weight);
    await assert.rejects(api("install"),/ELOOP/);
    fs.unlinkSync(weight);
  }
  fs.writeFileSync(weight,"corrupt");
  await api("remove");
  assert.equal(fs.existsSync(weight),false);
  assert.equal(fs.readFileSync(path.join(dest,"keep.txt"),"utf8"),"untouched");
});

test("UpscaleR real ONNX, scan models, RGB, grayscale, alpha and tiles",{skip:!process.env.TYPER_TEST_UPSCALE_DIR},async t=>{
  // Only copy the files named by the catalog, never the user's settings.
  const work=workspace();
  let page;
  t.after(async()=>{try{await page?.close();}finally{work.remove();}});
  const dest=path.join(work.profile,"TypeR-MangaJaNai");
  fs.mkdirSync(dest,{recursive:true});
  for(const file of Object.values(models.files)){
    for(const suffix of ["",".ok"]){
      const name=file.name+suffix;
      fs.copyFileSync(path.join(process.env.TYPER_TEST_UPSCALE_DIR,name),path.join(dest,name),fs.constants.COPYFILE_FICLONE);
    }
  }
  page=await launch(work);
  assert.equal(await page.evaluate(async()=>(await TypeRDesktop.upscale.status()).ready),true);
  const data=await page.evaluate(require("../../scripts/upscale-workload"),fs.readFileSync(path.resolve(__dirname,"../../../web/upscale-worker.js"),"utf8"),180000);
  t.diagnostic(JSON.stringify(data));
  assert.deepEqual(data.map(x=>x[0]),["1200","color"]);
  for(const [key,w,h,tiles,device,pixel] of data){
    assert.deepEqual([w,h,tiles],[58,802,device==="CPU"?3:2]);
    assert.ok(pixel[0]>100 && pixel[3]===255);
    assert.ok(key==="color"?pixel[0]>pixel[2]+50:pixel[0]===pixel[2]);
  }
  await t.test("Real mixed chapter in the UpscaleR dialog",()=>require("./upscale-dialog.cjs")(page,work,t));
});
