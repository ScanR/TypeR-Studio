"use strict";
// Inspect the payload without running the installer or registering the
// application. A cross-build can run all checks except the WebView2 launch.
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {root,read}=require("../scripts/distribution.cjs");
const {hash,launch,run}=require("./package-launch.cjs");
async function check(){
  const index=process.argv.indexOf("--target");
  const target=index<0?"":process.argv[index+1];
  const triple=target||read("rustc",["-vV"]).match(/^host: (.*)$/m)[1];
  assert.match(triple,/^(x86_64|aarch64)-pc-windows-(gnu|msvc)$/);
  const x64=triple.startsWith("x86_64"),arch=x64?"x64":"arm64";
  const dist=path.resolve(root,process.env.TYPER_DIST_DIR||"dist","windows-"+arch);
  const installer=path.join(dist,"TypeR-Studio-Rust-win-"+arch+".exe");
  const expected=path.resolve(root,process.env.CARGO_TARGET_DIR||"target",target,"production","typer-studio.exe");
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"typer-rust-package-"));
  try{
    run(process.env.SEVENZIP||"7z",["x",installer,"-o"+temp,"typer-studio.exe","WebView2Loader.dll"]);
    const bin=path.join(temp,"typer-studio.exe");
    const bytes=fs.readFileSync(bin);
    assert.equal(hash(bytes),hash(fs.readFileSync(expected)));
    assert.ok(!bytes.includes(Buffer.from("TYPER_RUST_AUTOMATION")));
    const header=bytes.readUInt32LE(60);
    assert.equal(bytes.readUInt32LE(header),0x4550);
    assert.equal(bytes.readUInt16LE(header+4),x64?0x8664:0xaa64);
    assert.equal(bytes.readUInt16LE(header+24),0x20b); // PE32+
    assert.equal(bytes.readUInt16LE(header+24+68),2); // GUI
    assert.equal(bytes.readUInt32LE(header+12),0,"COFF symbol table in production");
    assert.equal(bytes.readUInt32LE(header+16),0);
    const dll=path.join(temp,"WebView2Loader.dll");
    if(triple.endsWith("-gnu")){
      const metadata=JSON.parse(read("cargo",["metadata","--format-version","1","--filter-platform",triple,"--locked"]));
      const loader=metadata.packages.find(p=>p.name==="webview2-com-sys");
      const source=path.join(path.dirname(loader.manifest_path),arch,"WebView2Loader.dll");
      assert.equal(hash(fs.readFileSync(dll)),hash(fs.readFileSync(source)));
    }else assert.ok(!fs.existsSync(dll));
    console.log("PASS",triple,bytes.length,"bytes, installer payload verified");
    if(process.platform==="win32"&&process.arch===arch)await launch(temp,bin,[],"windows");
    else console.log("SKIP native Windows launch on",process.platform,process.arch);
  }finally{fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:200});}
}
if(require.main===module)check().catch(e=>{console.error(e);process.exitCode=1;});
