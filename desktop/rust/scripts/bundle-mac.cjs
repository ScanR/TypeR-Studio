"use strict";
// Build a self-contained macOS app with no Electron, Node or HTTP server.
// node scripts/bundle-mac.cjs [--bench] [--arch arm64|x64] [--zip] [--dmg]
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {execFileSync,spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const pkg=require("../../package.json");
const run=(cmd,args,options)=>execFileSync(cmd,args,{cwd:root,stdio:"inherit",...options});
const arch=process.argv.includes("--arch")?process.argv[process.argv.indexOf("--arch")+1]:os.arch();
if(os.platform()!=="darwin") throw Error("Run on a macOS build host");
const cpu=({arm64:"aarch64",x64:"x86_64",x86_64:"x86_64"})[arch];
if(!cpu)throw Error("Unsupported CPU "+arch);
const triple=cpu+"-apple-darwin";
const cross=cpu!==(os.arch()==="arm64"?"aarch64":"x86_64");
const extension=cross?["--target",triple]:[];
const bench=process.argv.includes("--bench");
const profile=process.argv.includes("--production")?"production":"release";
const product="TypeR Studio "+(bench?"Bench":"Rust");
const out=path.join(root,"dist",arch);
fs.mkdirSync(out,{recursive:true});
const app=path.join(out,product+".app");
const temp=fs.mkdtempSync(path.join(out,"bundle-"));
const bundle=path.join(temp,product+".app");
const contents=path.join(bundle,"Contents");
const mac=path.join(contents,"MacOS");
const resources=path.join(contents,"Resources");
const target=path.resolve(root,process.env.CARGO_TARGET_DIR||"target",cross?triple:"",profile);
function icon(){
  const source=path.resolve(root,"../build/icon.png");
  const folder=path.join(temp,"icon.iconset");
  fs.mkdirSync(folder);
  for(const size of [16,32,128,256,512])for(const scale of [1,2]){
    const name="icon_"+size+"x"+size+(scale===2?"@2x":"")+".png";
    const pixels=size*scale;
    run("sips",["-z",String(pixels),String(pixels),source,"--out",path.join(folder,name)],{stdio:"pipe"});
  }
  run("iconutil",["-c","icns",folder,"-o",path.join(resources,"icon.icns")]);
}
try{
  run("cargo",["build","--locked","--bin","typer-studio","--profile",profile,...extension,...(bench?["--features","automation"]:[])]);
  fs.mkdirSync(mac,{recursive:true});
  fs.mkdirSync(resources);
  const executable=path.join(mac,"typer-studio");
  fs.copyFileSync(path.join(target,"typer-studio"),executable);
  fs.chmodSync(executable,0o755);
  if(!bench && fs.readFileSync(executable).includes(Buffer.from("TYPER_RUST_AUTOMATION"))) throw Error("Test driver in a release build");
  // Some ld versions retain the entire local symbol table even when
  // Cargo requests stripping. Only change the private staging copy.
  if(spawnSync("codesign",["-d",executable],{stdio:"ignore"}).status===0)
    run("codesign",["--remove-signature",executable]);
  run("strip",["-S","-x",executable]);
  const info={
    CFBundleExecutable:"typer-studio",CFBundleName:product,CFBundleDisplayName:product,
    CFBundleIdentifier:pkg.build.appId+(bench?".benchmark":".rust"),
    CFBundlePackageType:"APPL",CFBundleVersion:pkg.version,CFBundleShortVersionString:pkg.version,
    CFBundleIconFile:"icon.icns",CFBundleInfoDictionaryVersion:"6.0",
    NSHighResolutionCapable:true,NSPrincipalClass:"NSApplication",NSSupportsAutomaticGraphicsSwitching:true,
    NSHumanReadableCopyright:pkg.build.copyright,LSApplicationCategoryType:pkg.build.mac.category,
    LSMinimumSystemVersion:"13.0",
    // Read by share_memory() in src/main.rs.
    LSEnvironment:{__XPC_JSC_useSharedArrayBuffer:"1"},
    ...(bench?{LSUIElement:true}:{
      ...pkg.build.mac.extendInfo,
      CFBundleURLTypes:pkg.build.protocols.map(p=>({CFBundleURLName:p.name,CFBundleURLSchemes:p.schemes,CFBundleTypeRole:"Editor"})),
    }),
  };
  const plist=path.join(contents,"Info.plist");
  fs.writeFileSync(plist,JSON.stringify(info));
  run("plutil",["-convert","xml1",plist]);
  icon();
  const identity=bench?"-":process.env.TYPER_CODESIGN_IDENTITY||"-";
  run("codesign",["--force","--options","runtime","--entitlements","resources/entitlements.plist","--sign",identity,bundle]);
  run("codesign",["--verify","--strict","--deep",bundle]);
  fs.rmSync(app,{recursive:true,force:true});
  fs.renameSync(bundle,app);
  if(process.argv.includes("--zip")&&!bench){
    const zip=path.join(out,require("./manifest.cjs").filenames("mac-"+(cpu==="aarch64"?"arm64":"x64")).payload);
    const next=path.join(temp,"release.zip");
    run("ditto",["-c","-k","--norsrc","--noextattr","--keepParent",app,next]);
    run("unzip",["-tq",next]);
    fs.renameSync(next,zip);
    console.log(zip);
  }
  if(process.argv.includes("--dmg")&&!bench){
    const next=path.join(temp,"release.dmg");
    const filename=require("./manifest.cjs").filenames("mac-"+(cpu==="aarch64"?"arm64":"x64")).payload;
    const dmg=path.join(out,filename.replace(/\.zip$/,".dmg"));
    run(process.execPath,["scripts/dmg.cjs",app,next,temp,...(process.argv.includes("--plain")?["--plain"]:[])]);
    if(identity!=="-")run("codesign",["--sign",identity,next]);
    run("hdiutil",["verify",next]);
    fs.renameSync(next,dmg);
    console.log(dmg);
  }
  console.log(app);
}finally{fs.rmSync(temp,{recursive:true,force:true});}
