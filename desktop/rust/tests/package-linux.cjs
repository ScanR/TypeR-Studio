"use strict";
// Start the exact packages, with no test driver. app.json is written by
// the production binary after the editor has reported that it is ready.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {hash,launch,run}=require("./package-launch.cjs");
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
      await launch(root,bin,args,kind,{image,notices:hash(notices)});
    }
  }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:4});}
}
if(require.main===module)check().catch(e=>{console.error(e.message);process.exitCode=1;});
