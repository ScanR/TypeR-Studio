"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const crypto=require("node:crypto");
const path=require("node:path");
const http=require("node:http");
const {once}=require("node:events");
const {execFileSync}=require("node:child_process");
const {sign,manifest,filenames}=require("../scripts/manifest.cjs");
const {launch,workspace}=require("./driver.cjs");
const machine=({darwin:"mac",linux:"linux",win32:"win"})[process.platform]+"-"+process.arch;
const version="99.77.31";
const mac=process.platform==="darwin";
function sample(root){
  if(!mac)return fs.readFileSync(process.platform==="win32"?path.join(process.env.SystemRoot,"System32","where.exe"):"/usr/bin/true");
  // A local, signed, minimal bundle. It is never executed.
  const bundle=path.join(root,"TypeR Studio Rust.app"),contents=path.join(bundle,"Contents");
  const bin=path.join(contents,"MacOS","typer-studio");
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  fs.copyFileSync("/usr/bin/true",bin);
  fs.chmodSync(bin,0o755);
  const plist=path.join(contents,"Info.plist");
  fs.writeFileSync(plist,JSON.stringify({CFBundleExecutable:"typer-studio",CFBundlePackageType:"APPL",
    CFBundleIdentifier:"fr.hayasaku.typer-studio.rust",CFBundleShortVersionString:version,CFBundleVersion:version}));
  execFileSync("/usr/bin/plutil",["-convert","xml1",plist]);
  execFileSync("/usr/bin/codesign",["-f","-s","-",bundle],{stdio:"pipe"});
  const zip=path.join(root,"test.zip");
  execFileSync("/usr/bin/ditto",["-c","-k","--keepParent",bundle,zip]);
  return fs.readFileSync(zip);
}
function appImage(){
  // CI may supply a packaged release. Without one test the signed channel,
  // archive boundaries and on-disk replacement with an inert ELF header.
  if(process.env.TYPER_TEST_IMAGE_FILE)return fs.readFileSync(process.env.TYPER_TEST_IMAGE_FILE);
  const bytes=Buffer.alloc(224);
  bytes.write("\x7fELF\x02\x01",0);
  bytes.write("AI\x02",8);
  bytes.writeUInt16LE(process.arch==="arm64"?183:62,18);
  bytes[40]=64;bytes[58]=64;bytes[60]=1;
  bytes.write("hsqs",128);
  bytes[168]=96;
  return bytes;
}
test("Each signed Linux channel has a distinct payload and index",()=>{
  for(const arch of ["arm64","x64"]){
    const base="TypeR-Studio-Rust-linux-"+arch;
    const pair=filenames("linux-"+arch+"-appimage");
    assert.equal(pair.payload,base+".AppImage");
    assert.equal(pair.index,base+".AppImage.json");
    assert.equal(filenames("linux-"+arch).index,base+".json");
    assert.throws(()=>filenames("mac-"+arch+"-appimage"));
  }
});

for(const image of (process.platform==="linux"?[false,true]:[false])){
const target=machine+(image?"-appimage":"");
test("Signed native updates verify the full package, platform and version before replacing anything on "+target,async t=>{
  const work=workspace(),dest=path.join(work.profile,"fixture-install");
  const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
  const signed=object=>sign(object,privateKey);
  const data=image?appImage():sample(work.dir);
  const file=filenames(target),info=manifest(target,data,version);
  const content=signed({id:"0000000000000001",builtAt:1,minShell:"0.0.1",
    files:{"web/index.html":{size:0,sha256:"b".repeat(64)}}});
  let response=null,bytes=data,requests=0;
  const server=http.createServer((req,res)=>{
    const name=path.posix.basename(new URL(req.url,"http://127.0.0.1").pathname);
    if(name==="desktop-update.json")return res.end(JSON.stringify(content));
    if(name===file.index&&response)return res.end(JSON.stringify(response));
    if(name===file.payload){requests++;return res.end(bytes);}
    res.writeHead(404);res.end();
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port;
  const boot=()=>launch({...work,env:{TYPER_TEST_PUBLIC_KEY:publicKey.export({format:"pem",type:"spki"}),
    TYPER_UPDATE_SITE:url,TYPER_TEST_INSTALLER_SITE:url,TYPER_TEST_APPIMAGE:image?"1":"0"}});
  let page;
  t.after(async()=>{try{if(page)await page.close();}finally{server.close();server.closeAllConnections();work.remove();}});
  const close=async()=>{const p=page;page=null;await p.close();};
  fs.mkdirSync(work.profile);
  if(mac)fs.mkdirSync(dest);
  const previous=mac?path.join(dest,"original"):dest;
  fs.writeFileSync(previous,"original");
  page=await boot();
  const check=()=>page.evaluate(()=>TypeRDesktop.checkForUpdates());
  await t.test("no installer and no downgrade",async()=>{
    if(image)assert.equal(await page.evaluate(()=>TypeRDesktop.nativeInstaller),file.payload);
    assert.equal(await check(),"none");
    response=signed({...info,version:"0.0.1"});assert.equal(await check(),"none");
    assert.equal(requests,0);
  });
  await t.test("bad signature, wrong platform, arbitrary URL, missing fields, oversized or non-release",async()=>{
    response={...signed(info),signature:Buffer.alloc(64).toString("base64")};
    assert.equal(await check(),"failed");
    for(const override of [{kind:"installer"},{target:"any"},{url:"file:///"},{sha256:undefined},{version:"1.2.3rc1"},{size:2**30}]){
      response=signed({...info,...override});
      assert.equal(await check(),"failed");
    }
    assert.equal(requests,0);
  });
  await t.test("corruption, overrun, short read, wrong format",async()=>{
    response=signed(info);
    for(const b of [Buffer.alloc(data.length),Buffer.concat([data,Buffer.alloc(1)]),data.subarray(1)]){
      bytes=b;assert.equal(await check(),"failed");
    }
    if(process.platform==="linux"){
      bytes=image?sample(work.dir):appImage();
      response=signed(manifest(target,bytes,version));assert.equal(await check(),"failed");
      response=signed(manifest(image?machine:machine+"-appimage",data,version));
      assert.equal(await check(),"failed");
    }
    bytes=Buffer.from("This is not a native program.");
    response=signed(manifest(target,bytes,version));assert.equal(await check(),"failed");
    assert.equal(fs.readFileSync(previous,"utf8"),"original");
    assert.equal(fs.readdirSync(work.profile).filter(f=>f.startsWith(".typer-upgrade-")).length,0);
  });
  await t.test("one shared fetch, monotonic progress and no changes until close",async()=>{
    bytes=data;response=signed(info);requests=0;
    const out=await page.evaluate(async()=>{
      let started=0,steps=[];
      const off=TypeRDesktop.onUpdateProgress(v=>steps.push(v));
      const result=await Promise.all([0,1,2].map(()=>TypeRDesktop.checkForUpdates(()=>started++)));
      await new Promise(resolve=>setTimeout(resolve,75));off();
      return {started,steps,result};
    });
    assert.equal(requests,1);
    assert.deepEqual(out.result,["ready","ready","ready"],fs.readFileSync(path.join(work.profile,"logs/main.log"),"utf8").split("\n").slice(-3).join("\n"));
    assert.ok(out.started>=1);
    assert.equal(out.steps.at(-1),100);
    assert.deepEqual(out.steps,[...out.steps].sort((a,b)=>a-b));
    assert.equal(fs.readFileSync(previous,"utf8"),"original");
  });
  await t.test("tampering after download cancels installation",async()=>{
    const dir=fs.readdirSync(work.profile).find(f=>f.startsWith(".typer-upgrade-"));
    fs.writeFileSync(path.join(work.profile,dir,"package"),"tampered");
    await close();
    assert.equal(fs.readFileSync(previous,"utf8"),"original");
  });
  if(process.platform==="linux")await t.test("do not overwrite a manual installation or follow a replaced path",async()=>{
    for(const symlink of [false,true]){
      page=await boot();assert.equal(await check(),"ready");
      const manual=path.join(work.profile,"manual");
      fs.writeFileSync(manual,"a different installation");
      fs.unlinkSync(dest);
      if(symlink)fs.symlinkSync(manual,dest);else fs.renameSync(manual,dest);
      await close();
      assert.equal(fs.readFileSync(dest,"utf8"),"a different installation");
      assert.equal(fs.lstatSync(dest).isSymbolicLink(),symlink);
      fs.unlinkSync(dest);fs.writeFileSync(dest,"original");
    }
  });
  await t.test("valid retry installs on close only in the throwaway profile",async()=>{
    if(page)await close();
    page=await boot();assert.equal(await check(),"ready");await close();
    if(mac){
      assert.ok(!fs.existsSync(previous));
      execFileSync("/usr/bin/codesign",["--verify","--strict","--deep",dest]);
      assert.ok(fs.existsSync(path.join(dest,"Contents/MacOS/typer-studio")));
    }else{
      assert.ok(fs.readFileSync(dest).equals(data));
      if(process.platform==="linux")assert.ok(fs.statSync(dest).mode&0o100);
    }
    assert.equal(fs.readdirSync(work.profile).filter(f=>f.startsWith(".typer-upgrade-")).length,0);
  });
});
}
