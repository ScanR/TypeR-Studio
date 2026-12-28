"use strict";
// Prepare a disposable copy of the exact Electron reference. No DevTools,
// Playwright injections or polling in either startup interval. Both binaries
// report TypeRDesktop.alive/ready on stdout, and accept the same test protocol.
const path=require("node:path");
const fs=require("node:fs");
const {execFileSync}=require("node:child_process");
const {createHash}=require("node:crypto");
const asar=require("@electron/asar");
const base=path.resolve(__dirname,"../../test-output/rust");
const linux=process.platform==="linux";
const linuxFolder=process.arch==="x64"?"linux-unpacked":"linux-"+process.arch+"-unpacked";
const bundle=linux?linuxFolder:"mac-"+process.arch+"/TypeR Studio.app";
const original=path.resolve(process.argv[2]||path.join(base,"electron",bundle));
const out=path.join(base,"instrumented");
const app=path.join(out,linux?"electron":"TypeR Studio.app");
const archive=linux?"resources/app.asar":"Contents/Resources/app.asar";
if(original===out||original.startsWith(out+path.sep)||out.startsWith(original+path.sep))throw Error("Keep the reference separate from the benchmark");
const run=(bin,args)=>execFileSync(bin,args,{encoding:"utf8"});
const dist=path.join(app,archive);
const src=path.join(out,"extracted");
const driver=String.raw`
const testReport=(event,data=null)=>process.stdout.write(JSON.stringify({event,data})+"\n");
if (!isTest || !process.env.TYPER_USER_DATA || process.env.TYPER_NO_UPDATE!=="1") throw Error("Benchmark needs a disposable profile");
let reading=false;
const listenForBenchmark=()=>{
  if(reading) return;
  reading=true;
  const readline=require("node:readline");
  readline.createInterface({input:process.stdin}).on("line",async line=>{
    const {id,cmd,code,folder}=JSON.parse(line);
    if(cmd==="quit")return app.exit(0);
    try{
      if(cmd==="directory"){
        // Supply a real Chromium FileSystemDirectoryHandle from the test
        // directory without a picker. The timed import starts afterwards.
        const root=require("node:path").resolve(process.env.TYPER_USER_DATA,"..","chapter");
        if(root!==folder)throw Error("Invalid benchmark directory");
        const debug=win.webContents.debugger;
        debug.attach("1.3");
        try{
          const at={x:120,y:220,data:{items:[],files:[folder],dragOperationsMask:1}};
          for(const type of ["dragEnter","dragOver","drop"])
            await debug.sendCommand("Input.dispatchDragEvent",{type,...at});
          testReport("test-result",{id,value:true});
        }finally{if(debug.isAttached())debug.detach();}
        return;
      }
      const value=await win.webContents.executeJavaScript(code);
      testReport("test-result",{id,value});
    }catch(error){testReport("test-result",{id,error:String(error),stack:error.stack});}
  }).on("close",()=>app.exit(0));
};
`;
const seed=String.raw`
if (process.isMainFrame) {
  localStorage.setItem("typer.web.onboarding","done");
  localStorage.setItem("typer.web.whatsNew.off","1");
  localStorage.setItem("typer.web.flowOffered","1");
  localStorage.setItem("typer.studio.photoshopOffered","declined");
}
`;
const patch=(file,raw,change)=>{
  if(raw===change)throw Error("Missing instrument point "+file);
  fs.writeFileSync(file,change);
};
(async()=>{
  fs.mkdirSync(base,{recursive:true});
  if(!fs.existsSync(path.join(original,archive)))throw Error("Build the Electron reference first");
  fs.rmSync(out,{force:true,recursive:true});
  fs.mkdirSync(out,{recursive:true});
  run("cp",[linux?"-a":"-cR",original,app]);
  asar.extractAll(dist,src);
  const main=path.join(src,"src/main.js");
  const raw=fs.readFileSync(main,"utf8");
  const edited=raw.replace('ipcMain.on("page-alive", () => {',driver+'\nipcMain.on("page-alive", () => {\n  testReport("alive");')
    .replace('ipcMain.on("page-ready", () => {','ipcMain.on("page-ready", () => {\n  testReport("ready"); listenForBenchmark();')
    .replace("    ...bounds,", "    ...bounds, width:1280, height:800, opacity:0.01, alwaysOnTop:true, skipTaskbar:true,")
    .replace('  if (saved && saved.maximized)', '  win.setIgnoreMouseEvents(true);\n  if (saved && saved.maximized)');
  if(!edited.includes('testReport("ready")')||!edited.includes('testReport("alive")')||!edited.includes("opacity:0.01"))throw Error("Incompatible reference");
  patch(main,raw,edited);
  const preload=path.join(src,"src/preload.js");
  const setup=fs.readFileSync(preload,"utf8");
  patch(preload,setup,setup+"\n"+seed);
  asar.uncacheAll();
  await asar.createPackageWithOptions(src,dist,{unpack:"*.node"});
  asar.uncacheAll();
  if(!linux){
    const hash=createHash("sha256").update(asar.getRawHeader(dist).headerString).digest("hex");
    const plist=path.join(app,"Contents/Info.plist");
    run("plutil",["-replace","ElectronAsarIntegrity","-json",JSON.stringify({"Resources/app.asar":{algorithm:"SHA256",hash}}),plist]);
    run("plutil",["-replace","CFBundleIdentifier","-string","fr.hayasaku.typer-studio.electron.benchmark",plist]);
    run("plutil",["-remove","CFBundleDocumentTypes",plist]);
    run("plutil",["-remove","CFBundleURLTypes",plist]);
    run("plutil",["-replace","LSUIElement","-bool","true",plist]);
    run("codesign",["--force","--sign","-",app]);
    run("codesign",["--verify","--strict",app]);
  }
  fs.rmSync(src,{recursive:true,force:true});
  console.log(app);
})().catch(err=>{console.error(err);process.exitCode=1;});
