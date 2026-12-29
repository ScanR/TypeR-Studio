"use strict";
// Include cargo's target-specific notices in portable binaries as well as
// installers. Only local sources in the locked graph are read. Nothing in
// this file is executed by the application.
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const z=require("node:zlib");
function notices(triple){
  const cargo=process.env.CARGO||"cargo";
  // Node does not inherit Cargo's jobserver descriptors.
  const env={...process.env};
  delete env.CARGO_MAKEFLAGS;
  delete env.MAKEFLAGS;
  const metadata=JSON.parse(execFileSync(cargo,
    ["metadata","--format-version","1","--filter-platform",triple,"--offline","--locked",
      ...(triple.includes("-linux-")?["--features","typer-glyphs/hinted"]:
          triple.endsWith("-apple-darwin")?["--features","typer-glyphs/color"]:[])],
    {env,encoding:"utf8",maxBuffer:24*1024*1024}));
  const crates=metadata.packages.filter(p=>p.source);
  const documents=new Map();
  const names=[];
  function add(text,refs){
    const value=text.replace(/\r\n/g,"\n").trim();
    if(!value)throw Error("Empty dependency notice");
    if(!documents.has(value))documents.set(value,documents.size+1);
    refs.add(documents.get(value));
  }
  function file(filename,refs){
    if(!fs.existsSync(filename)||!fs.statSync(filename).isFile())return;
    if(fs.statSync(filename).size>500000)throw Error("Unexpected notice size: "+filename);
    add(fs.readFileSync(filename,"utf8"),refs);
  }
  const apache=crates.find(p=>p.name==="sigilbuzz");
  for(const p of crates.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)){
    const root=path.dirname(p.manifest_path);
    const refs=new Set();
    if(p.license_file)file(path.resolve(root,p.license_file),refs);
    const key=({"https://github.com/madsmtm/objc2":"objc2",
      "https://github.com/wravery/webview2-rs":"webview2-com",
      "https://github.com/OpenByteDev/dlopen2":"dlopen2"})[p.repository]||p.name;
    const fallback=path.join(__dirname,"../resources/licenses",key+".txt");
    if(fs.existsSync(fallback))file(fallback,refs);
    else for(const filename of fs.readdirSync(root).sort()){
      if(/^(LICEN[CS]E|COPYING|NOTICE)(?![a-z])/i.test(filename))file(path.join(root,filename),refs);
    }
    if(p.name==="libdeflate-sys")file(path.join(root,"libdeflate/COPYING"),refs);
    if(p.name==="sigilbuzz-subset"&&apache)file(path.join(path.dirname(apache.manifest_path),"LICENSE-APACHE"),refs);
    if(!refs.size)throw Error("Missing notice in "+p.name+" "+p.version);
    names.push([p.name+" "+p.version,p.license||"See notice","["+[...refs].join(", ")+"]",
      p.repository||"https://crates.io/crates/"+p.name].join("  "));
  }
  const lines=["TypeR Studio","Rust dependencies","","This software is based in part on the work of the Independent JPEG Group.",
    "",...names,""];
  for(const [text,id]of documents)lines.push("["+id+"]",text,"");
  return lines.join("\n");
}
if(require.main===module){
  const text=notices(process.env.TARGET||process.argv[3]);
  const data=z.brotliCompressSync(text,{params:{[z.constants.BROTLI_PARAM_QUALITY]:process.env.PROFILE==="release"?11:9}});
  fs.writeFileSync(path.join(process.argv[2],"licenses.br"),data);
}
module.exports={notices};
