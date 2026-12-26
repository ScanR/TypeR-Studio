"use strict";
// On Windows with the MSVC Rust toolchain: node scripts/bundle-windows.cjs
// Cross-compile with --target x86_64-pc-windows-gnu and MinGW installed.
const fs=require("node:fs");
const path=require("node:path");
const {root,pkg,run,read,build}=require("./distribution.cjs");
const {out,base,triple,temp,exe,arch}=build("windows");
try{
  const args=[];
  const set=(name,value)=>args.push((process.platform==="win32"?"/D":"-D")+name+"="+value);
  set("ICON",path.join(root,"resources/typer-studio.ico"));
  set("VERSION",pkg.version);
  set("PROGRAM",exe);
  set("OUTFILE",path.join(out,base+".exe"));
  if(triple.includes("gnu")){
    const metadata=JSON.parse(read("cargo",["metadata","--format-version","1","--filter-platform",triple,"--locked"]));
    const loader=metadata.packages.find(p=>p.name==="webview2-com-sys");
    if(!loader)throw Error("Missing WebView2 loader");
    const dll=path.join(path.dirname(loader.manifest_path),arch,"WebView2Loader.dll");
    fs.accessSync(dll);
    set("LOADER",dll);
  }
  run(process.env.MAKENSIS||"makensis",[...args,path.join(root,"resources/windows.nsi")]);
  console.log(path.join(out,base+".exe"));
}finally{fs.rmSync(temp,{recursive:true,force:true});}
