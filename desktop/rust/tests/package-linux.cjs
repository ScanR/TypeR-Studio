"use strict";
// Start the exact packages, with no test driver. app.json is written by
// the production binary after the editor has reported that it is ready.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {spawn,execFileSync}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");
const {createHash}=require("node:crypto");
const {version}=require("../../package.json");
const hash=buffer=>createHash("sha256").update(buffer).digest("hex");
const run=(exe,args,options)=>execFileSync(exe,args,{encoding:"buffer",maxBuffer:24*1024*1024,timeout:60000,...options});
async function launch(root,bin,args,kind,image,notices){
  const home=path.join(root,kind);
  const exchange=path.join(home,"Exchange"),stamp=path.join(exchange,"app.json");
  const env={...process.env,HOME:home,XDG_CACHE_HOME:path.join(home,"cache"),
    XDG_CONFIG_HOME:path.join(home,"config"),XDG_DATA_HOME:path.join(home,"data"),TMPDIR:home,
    TYPER_USER_DATA:path.join(home,"profile"),TYPER_EXCHANGE_DIR:exchange,TYPER_NO_UPDATE:"1"};
  for(const name of ["TYPER_RUST_AUTOMATION","VERBOSE","APPIMAGE","APPDIR","OWD","ARGV0"])delete env[name];
  fs.mkdirSync(exchange,{recursive:true});
  // A .deb opened by another AppImage must still publish its own path.
  if(!args.length)Object.assign(env,{APPIMAGE:image,APPDIR:path.dirname(bin)});
  const options={env,cwd:home};
  assert.equal(hash(run(bin,[...args,"--licenses"],options)),notices);
  // A brand new profile stops at the interactive setup assistant. Import
  // a completed setup with the normal, signed-in-user independent transfer
  // command, exercising persistence through a second launch of each package.
  const stage=path.join(home,"migration");
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage,"export.lock"),"1");
  const settings=[["typer.web.onboarding","done"],["typer.web.whatsNew.off","1"],
    ["typer.web.flowOffered","1"],["typer.studio.photoshopOffered","declined"]];
  const part=Buffer.from(JSON.stringify({root:{i:0},table:[
    ["array",settings.map((_,i)=>[String(i),{i:i+1}]),settings.length],
    ...settings.map(([key,value])=>["array",[["0",key],["1",value]],2])
  ]}));
  fs.writeFileSync(path.join(stage,"1.bin"),part);
  fs.writeFileSync(path.join(stage,"manifest.json"),JSON.stringify({version:1,rows:[],settings:settings.length,
    local:[[1,part.length,hash(part)]]}));
  run(bin,[...args,"--import-electron"],{...options,env:{...env,TYPER_TRANSFER_STAGE:stage}});
  const receiptPath=path.join(stage,"receipt.json");
  const elapsed=Math.round(Date.now()-fs.statSync(receiptPath).mtimeMs);
  // One second to persist localStorage. A previously blocked GTK loop
  // would only close on unrelated activity, usually after ten seconds.
  console.log("import exit after receipt",elapsed+"ms");
  assert.ok(elapsed>=900&&elapsed<7000,"Import failed to honour its deadline");
  const receipt=JSON.parse(fs.readFileSync(receiptPath));
  assert.ok(receipt.ok&&receipt.settings===settings.length,JSON.stringify(receipt));
  const child=spawn(bin,args,{...options,detached:true,stdio:["ignore","ignore","pipe"]});
  let output="",exit;
  child.stderr.setEncoding("utf8").on("data",s=>output=(output+s).slice(-4096));
  const finished=new Promise(resolve=>{
    child.once("error",error=>{exit=String(error);resolve();});
    child.once("exit",(code,signal)=>{exit=signal||String(code);resolve();});
  });
  const start=Date.now();
  try{
    while(!fs.existsSync(stamp)&&exit===undefined&&Date.now()-start<60000)await delay(60);
    assert.ok(fs.existsSync(stamp),kind+" did not reach ready, exit "+exit+"\n"+output);
    const info=JSON.parse(fs.readFileSync(stamp,"utf8"));
    assert.deepEqual(info,{from:"TypeR Studio",version,path:fs.realpathSync(bin)});
    console.log("PASS",kind,"ready",Date.now()-start+"ms",path.basename(info.path));
  }finally{
    // Only the private process group created above, never another editor.
    if(exit===undefined&&child.pid){
      try{process.kill(-child.pid,"SIGTERM");}catch(e){if(e.code!=="ESRCH")throw e;}
      await Promise.race([finished,delay(3000,undefined,{ref:false})]);
      if(exit===undefined){process.kill(-child.pid,"SIGKILL");await finished;}
    }
  }
}
async function check(){
  assert.equal(process.platform,"linux");
  assert.ok(process.env.DISPLAY,"Run in Xvfb");
  const channel="linux-"+process.arch;
  const dir=path.resolve(__dirname,"..",process.env.TYPER_DIST_DIR||"dist",channel);
  const base=path.join(dir,"TypeR-Studio-Rust-"+channel),image=base+".AppImage";
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"typer-rust-package-"));
  try{
    const options={cwd:root};
    const bytes=fs.readFileSync(base+".bin");
    assert.ok(!bytes.includes(Buffer.from("TYPER_RUST_AUTOMATION")));
    const notices=run(base+".bin",["--licenses"],{...options,env:{...process.env,TYPER_NO_UPDATE:"1",
      TYPER_USER_DATA:path.join(root,"notices"),TYPER_EXCHANGE_DIR:path.join(root,"exchange")}});
    assert.ok(notices.length>10000);
    run("dpkg-deb",["--extract",base+".deb",root],options);
    run("tar",["xzf",base+".tar.gz"],options);
    run(image,["--appimage-extract"],options);
    const deb=path.join(root,"usr/bin/typer-studio-rust"),portable=path.join(root,"typer-studio-rust/typer-studio");
    const mounted=path.join(root,"squashfs-root/AppRun");
    for(const bin of [deb,portable,mounted])assert.equal(hash(fs.readFileSync(bin)),hash(bytes));
    assert.ok(fs.existsSync(path.join(path.dirname(portable),".typer-studio-portable")));
    const moved=path.join(root,"TypeR Studio (test)");
    fs.copyFileSync(image,moved);
    fs.chmodSync(moved,0o755);
    for(const [bin,args,kind] of [[deb,[],"deb"],[portable,[],"portable"],[moved,["--appimage-extract-and-run"],"AppImage"]]){
      await launch(root,bin,args,kind,image,hash(notices));
    }
  }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:4});}
}
if(require.main===module)check().catch(e=>{console.error(e.message);process.exitCode=1;});
