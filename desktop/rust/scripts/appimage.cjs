"use strict";
// Type 2 AppImage. The system WebKitGTK runs the editor, just as on a
// native installation. Only the single-file launcher is embedded here.
const {createHash}=require("node:crypto");
const path=require("node:path"),fs=require("node:fs");
const {root,run}=require("./distribution.cjs");
const artifacts={
  x64:["runtime-x86_64","2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"],
  arm64:["runtime-aarch64","00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444"]
};
module.exports=function appimage({id,desktop,bin,base,out,temp,arch}){
  const [name,sha]=artifacts[arch];
  const file=path.join(process.env.TYPER_RUNTIME_DIR||temp,name);
  if(!process.env.TYPER_RUNTIME_DIR){
    const base="https://github.com/AppImage/type2-runtime/releases/download/20251108/";
    run("curl",["-fsSL","--proto","=https","--max-time","120","-o",file,base+name]);
  }
  const launcher=fs.readFileSync(file);
  if(createHash("sha256").update(launcher).digest("hex")!==sha)throw Error("Invalid AppImage runtime for "+arch);
  const dir=path.join(temp,"AppDir");
  fs.mkdirSync(dir);
  const executable=path.join(dir,"typer-studio-rust");
  fs.copyFileSync(bin,executable);
  fs.chmodSync(executable,0o755);
  fs.symlinkSync("typer-studio-rust",path.join(dir,"AppRun"));
  fs.copyFileSync(path.join(root,"../build/icon.png"),path.join(dir,id+".png"));
  fs.symlinkSync(id+".png",path.join(dir,".DirIcon"));
  const entry=path.join(dir,id+".desktop");
  fs.writeFileSync(entry,fs.readFileSync(desktop,"utf8").replace("Exec=typer-studio-rust","Exec=AppRun"));
  run("desktop-file-validate",[entry]);
  const fsimg=path.join(temp,"app.sqfs"),target=path.join(temp,base+".AppImage");
  run("mksquashfs",[dir,fsimg,"-comp","zstd","-Xcompression-level","19","-b","1M","-noappend","-no-progress","-all-root","-processors","2"]);
  run("unsquashfs",["-s",fsimg],{stdio:"pipe"});
  fs.writeFileSync(target,launcher,{mode:0o755});
  fs.appendFileSync(target,fs.readFileSync(fsimg));
  const head=fs.readFileSync(target);
  if(head.toString("hex",8,11)!=="414902"||head.toString("ascii",launcher.length,launcher.length+4)!=="hsqs")
    throw Error("Invalid Type 2 AppImage");
  fs.renameSync(target,path.join(out,path.basename(target)));
};
