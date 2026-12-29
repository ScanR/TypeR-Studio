#!/usr/bin/env node
// Run explicitly before first opening Rust. Both apps must be closed.
// Read a private copy of Electron's stores, never the active database.
"use strict";
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {spawnSync}=require("node:child_process");
const {parseArgs}=require("node:util");
const home=os.homedir();
const base=process.platform==="darwin"?path.join(home,"Library/Application Support"):
  process.platform==="win32"?process.env.APPDATA:process.env.XDG_CONFIG_HOME||path.join(home,".config");
function exists(file){try{fs.lstatSync(file);return true;}catch(error){if(error.code==="ENOENT")return false;throw error;}}
function snapshot(src,dst,ownsLock=false){
  const copy=(a,b)=>{
    const info=fs.lstatSync(a);
    if(info.isDirectory()){
      fs.mkdirSync(b,{recursive:true,mode:0o700});
      for(const name of fs.readdirSync(a))if(name!=="LOCK")copy(path.join(a,name),path.join(b,name));
    }else if(info.isFile())fs.copyFileSync(a,b,fs.constants.COPYFILE_FICLONE|fs.constants.COPYFILE_EXCL);
    else throw Error("Unexpected link or device in profile database");
  };
  if(!ownsLock&&exists(path.join(src,"SingletonLock")))throw Error("Close TypeR Studio (Electron) before migrating");
  fs.mkdirSync(dst,{mode:0o700});
  const local=path.join("Local Storage","leveldb");
  if(exists(path.join(src,local)))copy(path.join(src,local),path.join(dst,local));
  const indexed=path.join(src,"IndexedDB");
  if(exists(indexed)){
    for(const dir of fs.readdirSync(indexed)){
      if(/^typer_app_0\.indexeddb\.(?:leveldb|blob)$/i.test(dir))copy(path.join(indexed,dir),path.join(dst,"IndexedDB",dir));
    }
  }
}
function migrate({from=path.join(base,"TypeR Studio"),to,app,launcher}){
  if(!app)throw Error("Pass --app followed by the path to the Rust app or executable");
  const source=fs.realpathSync(from),dest=path.resolve(to||path.join(base,"TypeR Studio Rust"));
  const exe=fs.realpathSync(app.endsWith(".app")?path.join(app,"Contents/MacOS/typer-studio"):app);
  if(!/^typer-studio(\.exe)?$/i.test(path.basename(exe)))throw Error("Expected the Rust executable");
  if(exists(dest)&&(!fs.lstatSync(dest).isDirectory()||fs.readdirSync(dest).length))throw Error("Destination must be a new profile");
  if(!(launcher&&dest===path.join(source,"TypeR Studio Rust"))&&!path.relative(source,dest).startsWith(".."+path.sep)&&path.parse(source).root===path.parse(dest).root)throw Error("Use a separate profile");
  const stage=fs.mkdtempSync(path.join(os.tmpdir(),"typer-transfer-"));
  const env={...process.env,TYPER_TRANSFER_STAGE:stage,TYPER_NO_UPDATE:"1"};
  for(const name of ["ELECTRON_RUN_AS_NODE","TYPER_USER_DATA","TYPER_RUST_AUTOMATION","NODE_OPTIONS"])delete env[name];
  try{
    // The transition launcher owns the Electron single-instance lock and
    // uses a separate sessionData directory. No editor opens these stores.
    snapshot(source,path.join(stage,"copy"),!!launcher);
    fs.writeFileSync(path.join(stage,"export.lock"),"1",{flag:"wx",mode:0o600});
    const options={env,timeout:31*60*1000,encoding:"utf8",stdio:["ignore","ignore","pipe"]};
    const read=launcher
      ?spawnSync(launcher,["--typer-export-copy"],options)
      :spawnSync(require("electron"),[path.join(__dirname,"electron-export.cjs")],options);
    if(read.status!==0)throw Error(read.error?.message||read.stderr?.trim().slice(-600)||"Electron snapshot failed");
    fs.rmSync(path.join(stage,"copy"),{force:true,recursive:true,maxRetries:5});
    if(to && dest!==path.join(base,"TypeR Studio Rust"))env.TYPER_USER_DATA=dest;
    const run=spawnSync(exe,["--import-electron"],options);
    const file=path.join(stage,"receipt.json");
    const receipt=exists(file)?JSON.parse(fs.readFileSync(file,"utf8")):null;
    if(run.status!==0||!receipt?.ok){
      throw Error(receipt?"Import failed at "+receipt.step+" ("+receipt.code+")":run.error?.message||run.stderr?.trim().slice(-600)||"No import receipt");
    }
    const manifest=JSON.parse(fs.readFileSync(path.join(stage,"manifest.json"),"utf8"));
    if(receipt.rows!==manifest.rows.length||receipt.settings!==manifest.settings)throw Error("Incomplete transfer");
    for(const file of ["window.json","updates.json","upscale-folder.json","upscale-library.json"]){
      const src=path.join(source,file);
      if(!exists(src)||!fs.lstatSync(src).isFile())continue;
      fs.copyFileSync(src,path.join(dest,file),fs.constants.COPYFILE_EXCL);
    }
    return receipt;
  }finally{fs.rmSync(stage,{recursive:true,force:true,maxRetries:5});}
}
module.exports={migrate,snapshot};
if(require.main===module){
  try{
    const options=parseArgs({options:{from:{type:"string"},to:{type:"string"},app:{type:"string"}}});
    const result=migrate(options.values);
    console.log("Imported",result.settings,"settings and",result.rows,"records. Sign in again and reselect linked files when needed.");
  }catch(error){console.error(error.message);process.exitCode=1;}
}
