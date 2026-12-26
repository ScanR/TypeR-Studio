"use strict";
// Reuse the project's Retina background, application icon and Finder layout.
// Only packaging the branded disk image uses the existing build dependency.
const path=require("node:path"),fs=require("node:fs");
const {root,pkg,run}=require("./distribution.cjs");
const [app,dmg,temp]=process.argv.slice(2);
const volumeName=path.basename(app,".app");
async function make(){
  const folder=path.join(temp,"distribution");
  if(process.argv.includes("--plain")){
    fs.mkdirSync(folder);
    run("ditto",[app,path.join(folder,path.basename(app))]);
    fs.symlinkSync("/Applications",path.join(folder,"Applications"));
    run("hdiutil",["create","-fs","HFS+","-format","UDBZ","-srcfolder",folder,"-volname",volumeName,dmg]);
    return;
  }
  const {customizeDmg}=require("dmg-builder/out/dmgUtil.js");
  const config=pkg.build.dmg;
  const packager={
    getResource:async p=>p,
    getTempFile:async suffix=>path.join(temp,"settings"+suffix),
    packagerOptions:{},
    info:{
      tempDirManager:{getTempFile:async({suffix})=>path.join(temp,"background"+suffix)},
      getWorkspaceRoot:async()=>root
    }
  };
  const rendered=await customizeDmg({
    appPath:app,artifactPath:dmg,volumeName,
    specification:{...config,format:"UDBZ",icon:path.join(app,"Contents/Resources/icon.icns"),
      background:path.resolve(root,"..",config.background)},
    packager
  });
  if(!rendered)throw Error("Disk image was not created");
}
make().catch(error=>{console.error(error);process.exitCode=1;});
