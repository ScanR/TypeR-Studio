"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {launch,workspace}=require("./driver.cjs");
const createFaces=require("./font-files.cjs").createFaces;
const hash=b=>crypto.createHash("sha256").update(b).digest("hex");
test("Fontconfig folders and live installation outside the usual roots",{skip:process.platform!=="linux",timeout:60000},async t=>{
  const work=workspace(),other=path.join(work.dir,"Polices importées");
  const config=path.join(work.dir,"custom-fonts.conf");
  const env={FONTCONFIG_FILE:config};
  let app;
  try{
    app=await launch(work);
    const made=await app.evaluate(createFaces);
    await app.close();
    app=null;
    const files=Object.fromEntries(Object.entries(made).map(([k,b])=>[k,Buffer.from(b,"base64")]));
    const child=path.join(other,"samples","one");
    fs.mkdirSync(child,{recursive:true});
    const esc=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
    fs.writeFileSync(config,'<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">'+
      '<fontconfig><include>/etc/fonts/fonts.conf</include><dir>'+esc(other)+'</dir><cachedir>'+esc(work.dir)+'</cachedir></fontconfig>');
    fs.writeFileSync(path.join(child,"sample.ttf"),files.TStudioTestRegular);
    fs.writeFileSync(path.join(work.dir,"ignored.ttf"),files.TStudioTestOther);
    fs.symlinkSync(path.join(work.dir,"ignored.ttf"),path.join(child,"symlink.ttf"));
    app=await launch({...work,env});
    const current=()=>app.evaluate(async()=>{
      const files=(await queryLocalFonts()).filter(f=>f.postscriptName.startsWith("TStudioTest"));
      const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),v=>v.toString(16).padStart(2,"0")).join("");
      return Object.fromEntries(await Promise.all(files.map(async f=>[f.postscriptName,await hash(await(await f.blob()).arrayBuffer())])));
    });
    let expected={TStudioTestRegular:hash(files.TStudioTestRegular)};
    await t.test("the catalogue sees a nested configured folder, no adjacent files or symlinks",async()=>{
      assert.deepEqual(await current(),expected);
    });
    const path2=path.join(child,"added.ttf");
    const start=()=>app.evaluate(()=>{window.noticed=0;TypeRDesktop.onFontsChanged(()=>window.noticed++);});
    await t.test("a new file is listed on change without a reload",async()=>{
      await start();
      fs.writeFileSync(path2,files.TStudioTestBold);
      await app.waitForFunction(()=>window.noticed>0);
      expected.TStudioTestBold=hash(files.TStudioTestBold);
      assert.deepEqual(await current(),expected);
    });
    await t.test("a changed file invalidates its old reader",async()=>{
      await app.evaluate(async()=>{
        window.noticed=0;
        window.old=(await queryLocalFonts({postscriptNames:["TStudioTestBold"]}))[0];
      });
      fs.writeFileSync(path2,files.TStudioTestNew);
      await app.waitForFunction(()=>window.noticed>0);
      delete expected.TStudioTestBold;
      expected.TStudioTestNew=hash(files.TStudioTestNew);
      assert.deepEqual(await current(),expected);
      assert.equal(await app.evaluate(async()=>{try{await old.blob();return "wrong";}catch(e){return e.name;}}),"NotReadableError");
    });
    await t.test("a removed file leaves the catalogue",async()=>{
      await app.evaluate(()=>{window.noticed=0;});
      fs.unlinkSync(path2);
      await app.waitForFunction(()=>window.noticed>0);
      delete expected.TStudioTestNew;
      assert.deepEqual(await current(),expected);
    });
    assert.deepEqual(app.problems,[]);
  }finally{try{if(app)await app.close();}finally{work.remove();}}
});
