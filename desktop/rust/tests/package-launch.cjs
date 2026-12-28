"use strict";
// Start the exact packages, with no test driver. app.json is written by
// the production binary after the editor has reported that it is ready.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs");
const {spawn,execFileSync}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");
const {createHash}=require("node:crypto");
const {version}=require("../../package.json");
const hash=buffer=>createHash("sha256").update(buffer).digest("hex");
const run=(exe,args,options)=>execFileSync(exe,args,{encoding:"buffer",maxBuffer:24*1024*1024,timeout:60000,...options});
async function launch(root,bin,args,kind,{image,notices,installed=bin}={}){
  const home=path.join(root,kind);
  const exchange=path.join(home,"Exchange"),stamp=path.join(exchange,"app.json");
  const env={...process.env,HOME:home,XDG_CACHE_HOME:path.join(home,"cache"),
    XDG_CONFIG_HOME:path.join(home,"config"),XDG_DATA_HOME:path.join(home,"data"),TMPDIR:home,
    TYPER_USER_DATA:path.join(home,"profile"),TYPER_EXCHANGE_DIR:exchange,TYPER_NO_UPDATE:"1"};
  for(const name of ["TYPER_RUST_AUTOMATION","VERBOSE","APPIMAGE","APPDIR","OWD","ARGV0"])delete env[name];
  if(process.platform==="win32")env.WEBVIEW2_USER_DATA_FOLDER=path.join(env.TYPER_USER_DATA,"WebView");
  if(process.platform==="darwin")env.CFFIXED_USER_HOME=home;
  fs.mkdirSync(exchange,{recursive:true});
  // A .deb opened by another AppImage must still publish its own path.
  if(image&&!args.length)Object.assign(env,{APPIMAGE:image,APPDIR:path.dirname(bin)});
  const options={env,cwd:home};
  const text=run(bin,[...args,"--licenses"],options);
  if(notices)assert.equal(hash(text),notices);
  else assert.ok(text.length>10000);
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
  if(process.platform==="linux")assert.ok(elapsed>=900&&elapsed<7000,"Import failed to honour its deadline");
  const receipt=JSON.parse(fs.readFileSync(receiptPath));
  assert.ok(receipt.ok&&receipt.settings===settings.length,JSON.stringify(receipt));
  const group=process.platform!=="win32";
  const child=spawn(bin,args,{...options,detached:group,stdio:["ignore","ignore","pipe"]});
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
    if(process.platform==="win32")info.path=fs.realpathSync(info.path);
    assert.deepEqual(info,{from:"TypeR Studio",version,path:fs.realpathSync(installed)});
    console.log("PASS",kind,"ready",Date.now()-start+"ms",path.basename(info.path));
  }finally{
    // Only the private process group created above, never another editor.
    if(exit===undefined&&child.pid){
      const stop=signal=>{
        if(!group)return child.kill(signal);
        try{process.kill(-child.pid,signal);}catch(e){if(e.code!=="ESRCH")throw e;}
      };
      stop("SIGTERM");
      await Promise.race([finished,delay(3000,undefined,{ref:false})]);
      if(exit===undefined){stop("SIGKILL");await finished;}
    }
  }
}
module.exports={hash,launch,run};
