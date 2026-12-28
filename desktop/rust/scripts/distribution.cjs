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

// The panic locations in dependencies can contain an absolute path
// into the builder's home directory. Keep crate names and line numbers.
// Pass complete arguments even when Cargo lives under a path with spaces.
function remap(home){
  const registry=path.resolve(root,home,"registry","src");
  const flags=new Set();
  for(const base of new Set([registry,fs.existsSync(registry)?fs.realpathSync(registry):registry])){
    // The fallback also covers a registry downloaded on the first build.
    flags.add("--remap-path-prefix="+base+"=crates");
    if(!fs.existsSync(base))continue;
    for(const dir of fs.readdirSync(base,{withFileTypes:true})){
      if(dir.isDirectory())flags.add("--remap-path-prefix="+path.join(base,dir.name)+"=crates");
    }
  }
  return [...flags];
}

function compilerOptions(env,dir=root){
  const home=env.CARGO_HOME||path.join(require("node:os").homedir(),".cargo");
  const flags=remap(home);
  // Cargo ignores build.rustflags when an environment override is
  // present. Prepend the mappings so any explicit user mapping wins.
  if(env.CARGO_ENCODED_RUSTFLAGS!==undefined||env.RUSTFLAGS!==undefined){
    const previous=env.CARGO_ENCODED_RUSTFLAGS??env.RUSTFLAGS.split(" ").filter(Boolean).join("\x1f");
    const joined=flags.join("\x1f")+(previous?"\x1f"+previous:"");
    return {options:[],env:{...env,CARGO_ENCODED_RUSTFLAGS:joined}};
  }
  const options=["--config","build.rustflags="+JSON.stringify(flags)];
  // Cargo can merge arrays but not a string and an array. A local
  // string setting must still work, including on an offline build host.
  try{
    read("cargo",["locate-project",...options],{cwd:dir,env});
  }catch(error){
    if(!String(error.stderr).includes("failed to merge key `rustflags`"))throw error;
    return {options:[],env};
  }
  return {options,env};
}

function compile(profile,extension,features=[]){
  const {options,env}=compilerOptions(process.env);
  run("cargo",["build",...options,"--locked","--bin","typer-studio","--profile",profile,...extension,...features],{env});
}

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
    compile(profile,target?["--target",target]:[]);
  if(fs.readFileSync(exe).includes(Buffer.from("TYPER_RUST_AUTOMATION")))throw Error("Test driver in a release build");
  const platform=(os==="windows"?"win":os)+"-"+arch;
  const base="TypeR-Studio-Rust-"+platform;
  const temp=fs.mkdtempSync(path.join(out,"bundle-"));
  return {out,arch,exe,base,temp,triple};
}
module.exports={root,pkg,run,read,build,compile,compilerOptions};
