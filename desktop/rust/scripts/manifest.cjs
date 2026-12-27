"use strict";
// Build the detached manifest only on an explicit signing invocation. A release
// publishes the named payload and JSON together, alongside the normal downloads.
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");

function filenames(target){
  if(/^linux-(?:arm64|x64)-appimage$/.test(target)){
    const payload="TypeR-Studio-Rust-"+target.slice(0,-9)+".AppImage";
    return {payload,index:payload+".json"};
  }
  if(!/^(?:linux|mac|win)-(?:arm64|x64)$/.test(target))throw Error("Unsupported platform "+target);
  const suffix={mac:"zip",win:"exe",linux:"bin"}[target.split("-")[0]];
  return {payload:"TypeR-Studio-Rust-"+target+"."+suffix,index:"TypeR-Studio-Rust-"+target+".json"};
}
function manifest(target,data,version){
  filenames(target);
  if(!/^\d+\.\d+\.\d+$/.test(version)||!data.length||data.length>128*1024*1024)throw Error("Invalid installer");
  return {kind:"TypeR Studio Rust installer v1",target,version,size:data.length,
    sha256:crypto.createHash("sha256").update(data).digest("hex")};
}
function sign(value,key){
  const payload=JSON.stringify(value);
  return {payload,signature:crypto.sign(null,Buffer.from(payload),key).toString("base64")};
}
module.exports={sign,manifest,filenames};
if(require.main===module){
  const [platform,folder]=process.argv.slice(2);
  if(!platform||!folder||!process.env.TYPER_UPDATE_KEY)throw Error("Set TYPER_UPDATE_KEY, then pass the platform and release directory");
  const {payload,index}=filenames(platform);
  const bytes=fs.readFileSync(path.join(folder,payload));
  if(bytes.includes(Buffer.from("TYPER_RUST_AUTOMATION")))throw Error("Refusing to sign a test binary");
  const pkg=require("../../package.json");
  const signed=sign(manifest(platform,bytes,pkg.version),fs.readFileSync(process.env.TYPER_UPDATE_KEY));
  const pin=fs.readFileSync(path.join(__dirname,"../../src/update-key.pub.pem"));
  if(!crypto.verify(null,Buffer.from(signed.payload),pin,Buffer.from(signed.signature,"base64")))
    throw Error("The signing key does not correspond to this release");
  fs.writeFileSync(path.join(folder,index),JSON.stringify(signed)+"\n");
}
