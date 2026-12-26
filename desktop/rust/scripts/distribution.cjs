"use strict";
// Helpers shared by the standalone Linux and Windows packages. Node and Cargo
// run on the build host only.
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const pkg=require("../../package.json");
const run=(exe,args,options)=>execFileSync(exe,args,{cwd:root,stdio:"inherit",...options});
const read=(exe,args,options)=>run(exe,args,{stdio:"pipe",encoding:"utf8",maxBuffer:24*1024*1024,...options}).trim();

function build(os){
  const index=process.argv.indexOf("--target");
  const target=index>=0?process.argv[index+1]:"";
  const arch=target?({aarch64:"arm64",x86_64:"x64"})[target.split("-")[0]]:process.arch;
  if(!["arm64","x64"].includes(arch)||(target?!target.includes(os):(process.platform!==(os==="windows"?"win32":os))))throw Error("Unsupported platform "+target);
  const profile=process.argv.includes("--production")?"production":"release";
  const triple=target||read("rustc",["-vV"]).match(/^host: (.*)$/m)[1];
  const out=path.resolve(root,process.env.TYPER_DIST_DIR||"dist",os+"-"+arch);
  const buildDir=path.resolve(root,process.env.CARGO_TARGET_DIR||"target",target,profile);
  const exe=path.join(buildDir,os==="windows"?"typer-studio.exe":"typer-studio");
  fs.mkdirSync(out,{recursive:true});
  if(!process.argv.includes("--no-build"))
    run("cargo",["build","--locked","--bin","typer-studio","--profile",profile,...(target?["--target",target]:[])]);
  if(fs.readFileSync(exe).includes(Buffer.from("TYPER_RUST_AUTOMATION")))throw Error("Test driver in a release build");
  const platform=(os==="windows"?"win":os)+"-"+arch;
  const base="TypeR-Studio-Rust-"+platform;
  const temp=fs.mkdtempSync(path.join(out,"bundle-"));
  return {out,arch,exe,base,temp,triple};
}
module.exports={root,pkg,run,read,build};
