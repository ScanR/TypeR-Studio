"use strict";
// Validate the installed layout, including code signatures after extraction.
// No Finder installation, registration of a login item or online update.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {root,pkg}=require("../scripts/distribution.cjs");
const {filenames}=require("../scripts/manifest.cjs");
const {hash,launch,run}=require("./package-launch.cjs");
async function check(){
  assert.equal(process.platform,"darwin");
  const index=process.argv.indexOf("--arch");
  const arch=index<0?process.arch:process.argv[index+1];
  assert.ok(["arm64","x64"].includes(arch));
  const folder=path.join(root,"dist",arch),name="TypeR Studio Rust.app";
  const zip=path.join(folder,filenames("mac-"+arch).payload);
  const dmg=zip.replace(/\.zip$/,".dmg");
  const icon="Contents/Resources/icon.icns",bin="Contents/MacOS/typer-studio",info="Contents/Info.plist";
  const original=path.join(folder,name);
  const product=JSON.parse(run("plutil",["-convert","json","-o","-",path.join(original,info)]));
  assert.equal(product.CFBundleIdentifier,pkg.build.appId+".rust");
  assert.equal(product.CFBundleShortVersionString,pkg.version);
  assert.equal(product.CFBundleVersion,pkg.version);
  assert.deepEqual(product.LSEnvironment,require("../scripts/engine.cjs"));
  assert.equal(product.LSEnvironment.MallocLargeCache,"0");
  assert.equal(product.LSEnvironment.__XPC_MallocLargeCache,undefined);
  assert.deepEqual(product.CFBundleURLTypes.map(t=>t.CFBundleURLSchemes),pkg.build.protocols.map(t=>t.schemes));
  assert.equal(product.CFBundleExecutable,path.basename(bin));
  assert.equal(product.LSMinimumSystemVersion,"13.0");
  assert.ok(!product.LSUIElement);
  assert.equal(run("lipo",["-archs",path.join(original,bin)]).toString().trim(),arch==="arm64"?"arm64":"x86_64");
  const reference=new Map([bin,info,icon].map(f=>[f,hash(fs.readFileSync(path.join(original,f)))]));
  const verify=(dir,kind)=>{
    const app=path.join(dir,name);
    run("codesign",["--verify","--strict","--deep",app]);
    for(const [rel,checksum]of reference){
      const file=path.join(app,rel);
      assert.ok(fs.lstatSync(file).isFile());
      assert.equal(hash(fs.readFileSync(file)),checksum,kind+" "+rel);
    }
    console.log("PASS",kind,arch,product.CFBundleShortVersionString);
  };
  // Launch from the canonical path so the file grant and app.json use
  // the same name even if TMPDIR goes through the /var symlink.
  const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"typer-rust-package-"));
  const volume=path.join(temp,"volume"),unzipped=path.join(temp,"extracted");
  let mounted=false;
  try{
    run("ditto",["-x","-k",zip,unzipped]);
    verify(unzipped,"zip");
    fs.mkdirSync(volume);
    run("hdiutil",["attach","-readonly","-nobrowse","-noautoopen","-mountpoint",volume,dmg]);
    mounted=true;
    verify(volume,"dmg");
    assert.equal(fs.readlinkSync(path.join(volume,"Applications")),"/Applications");
    run("hdiutil",["detach",volume]);
    mounted=false;
    const bundle=path.join(unzipped,name);
    // Ventura cannot isolate the storage of a persistent WebKit profile.
    if(process.argv.includes("--launch")&&Number(os.release().split(".")[0])>=23){
      await launch(temp,path.join(bundle,bin),[],"mac",{installed:bundle});
    }else{
      const env={...process.env,TYPER_NO_UPDATE:"1",TYPER_USER_DATA:path.join(temp,"profile"),
        TYPER_EXCHANGE_DIR:path.join(temp,"exchange"),CFFIXED_USER_HOME:temp,HOME:temp};
      const notices=run(path.join(bundle,bin),["--licenses"],{env});
      assert.ok(notices.length>10000);
      console.log("SKIP editor launch (use --launch on macOS 14 or newer)");
    }
  }finally{
    // Never descend into an attached volume during cleanup.
    if(mounted)run("hdiutil",["detach",volume]);
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:5});
  }
}
if(require.main===module)check().catch(error=>{console.error(error);process.exitCode=1;});
