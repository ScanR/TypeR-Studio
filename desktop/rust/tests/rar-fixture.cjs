"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFileSync,spawnSync}=require("node:child_process");
const {crc32}=require("./zip-fixture.cjs");
const buf=(...items)=>Buffer.concat(items.map(v=>typeof v==="number"?Buffer.of(v):v));
const u32=v=>{const b=Buffer.alloc(4);b.writeUInt32LE(v>>>0);return b;};
const u16=v=>{const b=Buffer.alloc(2);b.writeUInt16LE(v&65535);return b;};
function variable(n){const data=[];while(n>127){data.push((n&127)|128);n=Math.floor(n/128);}return buf(...data,n);}
function hdr(...args){
  const payload=buf(...args),all=buf(variable(payload.length),payload);
  return buf(u32(crc32(all)),all);
}
function stored(name,data,flags=0,kind=2){
  const n=Buffer.from(name),len=variable(data.length);
  return buf(hdr(kind,2|flags,len,6,len,32,u32(1653878000),u32(crc32(data)),0,0,variable(n.length),n),data);
}
function rar5(entries,comments="TypeR 5",extras=[]){
  return buf(82,97,114,33,26,7,1,0,hdr(1,0,0),stored("CMT",Buffer.from(comments),0,3),
    ...entries.map(row=>stored(row.name,row.data)),...extras,hdr(5,0,0));
}
function rar4(entries){
  const header=(kind,flags,data)=>{
    const payload=buf(kind,u16(flags),u16(7+data.length),data);return buf(u16(crc32(payload)),payload);
  };
  return buf(82,97,114,33,26,7,0,header(0x73,0,Buffer.alloc(6)),
    ...entries.map(({name,data})=>{
      const n=Buffer.from(name);
      const fields=buf(u32(data.length),u32(data.length),3,u32(crc32(data)),u32(0x569b7600),29,0x30,u16(n.length),u32(0o100644),n);
      return buf(header(0x74,0x8000,fields),data);
    }),header(0x7b,0,Buffer.alloc(0)));
}
const rarTools=!spawnSync("rar").error&&!spawnSync("unrar").error;
function pictures(){
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:300,height:240});
  png.data.fill(255);
  const bytes=PNG.sync.write(png);
  return [{name:"pages/10.png",data:bytes},{name:"pages/2.png",data:bytes},
     {name:"pages/notes.txt",data:Buffer.from("Bulles et légendes. À conserver.\n".repeat(730))}];
}
function compressed(cwd,file,entries,solid){
  fs.mkdirSync(path.join(cwd,"pages"),{recursive:true});
  for(const entry of entries)fs.writeFileSync(path.join(cwd,entry.name),entry.data);
  fs.writeFileSync(path.join(cwd,"comment"),"Keep this TypeR comment\n");
  execFileSync("rar",["a","-ma5","-idq","-zcomment","-qo+",solid?"-s":"-s-",file,"pages"],{cwd});
}
module.exports={rar4,rar5,rarTools,hdr,stored,pictures,compressed};
