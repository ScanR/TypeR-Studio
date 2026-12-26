"use strict";
// Native Linux build. The .deb uses the distro libraries and the portable
// distribution keeps the side-by-side self-updater available.
const fs=require("node:fs");
const path=require("node:path");
const {root,pkg,run,read,build}=require("./distribution.cjs");
const {out,base,triple,temp,exe,arch}=build("linux");
const id="fr.hayasaku.typer_studio.rust";
function copy(src,dest,mode=0o644){
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(src,dest);fs.chmodSync(dest,mode);
}
try{
  const archDeb=arch==="x64"?"amd64":"arm64";
  if(read("dpkg",["--print-architecture"])!==archDeb)throw Error("Package on the target Debian architecture, got "+triple);
  const pkgName="typer-studio-rust";
  const stage=path.join(temp,"deb"),metadata=path.join(stage,"DEBIAN");
  const bin=path.join(stage,"usr/bin",pkgName);
  copy(exe,bin,0o755);
  copy(path.join(root,"../build/icon.png"),path.join(stage,"usr/share/icons/hicolor/1024x1024/apps",id+".png"));
  const desktop=path.join(root,"resources",id+".desktop");
  run("desktop-file-validate",[desktop]);
  copy(desktop,path.join(stage,"usr/share/applications",id+".desktop"));
  fs.mkdirSync(path.join(temp,"debian"));
  // Derive minimum runtime versions from the linked binary on the build host.
  fs.writeFileSync(path.join(temp,"debian/control"),"Source: "+pkgName+"\nSection: graphics\nPriority: optional\nMaintainer: ScanR\n\nPackage: "+pkgName+"\nArchitecture: "+archDeb+"\nDescription: TypeR Studio\n");
  const deps=read("dpkg-shlibdeps",["-O","-e"+bin],{cwd:temp}).replace(/^shlibs:Depends=/,"");
  if(!deps.includes("libwebkit2gtk"))throw Error("Missing WebKitGTK dependency");
  fs.mkdirSync(metadata);
  const size=read("du",["-ks",stage]).split(/\s+/)[0];
  fs.writeFileSync(path.join(metadata,"control"),[
    "Package: "+pkgName,"Version: "+pkg.version,"Architecture: "+archDeb,"Maintainer: ScanR",
    "Section: graphics","Priority: optional","Installed-Size: "+size,"Depends: "+deps+", xdg-utils, ca-certificates",
    "Homepage: https://typer.hayasaku.fr/","Description: TypeR Studio for manga and comics typesetting",""
  ].join("\n"));
  run("dpkg-deb",["--root-owner-group","-Zxz","-z7","--build",stage,path.join(out,base+".deb")]);
  const portable=path.join(temp,pkgName);
  copy(exe,path.join(portable,"typer-studio"),0o755);
  fs.writeFileSync(path.join(portable,".typer-studio-portable"),"1\n");
  fs.writeFileSync(path.join(portable,"README.txt"),"Run ./typer-studio\nRequired Linux packages\n"+deps+", xdg-utils, ca-certificates\n");
  run("tar",["czf",path.join(out,base+".tar.gz"),"-C",temp,pkgName]);
  copy(exe,path.join(out,base+".bin"),0o755);
  if(!process.argv.includes("--no-appimage"))require("./appimage.cjs")({id,desktop,bin,base,out,temp,arch});
  console.log(out);
}finally{fs.rmSync(temp,{recursive:true,force:true});}
