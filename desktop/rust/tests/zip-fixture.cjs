"use strict";
const path=require("node:path"),fs=require("node:fs"),z=require("node:zlib");
function u16(n){const data=Buffer.alloc(2);data.writeUInt16LE(n);return data;}
function u32(n){const data=Buffer.alloc(4);data.writeUInt32LE(n>>>0);return data;}
const table=Uint32Array.from({length:256},(_,c)=>{
  for(let i=0;i<8;i++)c=c&1?0xedb88320^(c>>>1):c>>>1;
  return c;
});
function crc32(buf){
  if(z.crc32)return z.crc32(buf);
  let crc=-1;
  for(const x of buf)crc=(crc>>>8)^table[(crc^x)&255];
  return (crc^-1)>>>0;
}
// Make independent ZIPs with descriptors, comments, Unicode names,
// an extra field and a different physical and directory order.
function archive(entries){
  let at=0;const local=[],central=[],raw=new Map();
  for(const {name,data=Buffer.alloc(0),store=false,descriptor=false,method=store?0:8,crc:badCrc,
    flags=0,localName=name,specifiedSize=data.length} of entries){
    const packed=method===0?data:z.deflateRawSync(data);
    const fields=[u16(20),u16(2048|flags|(descriptor?8:0)),u16(method),u16(2114),u16(22202)];
    const sizes=Buffer.concat([u32(badCrc??crc32(data)),u32(packed.length),u32(specifiedSize)]);
    const comment=Buffer.from("Note "+name);
    const extra=Buffer.from([1,75,3,0,45,158,193]);
    const entry=Buffer.concat([u32(0x04034b50),...fields,descriptor?Buffer.alloc(12):sizes,
      u16(Buffer.byteLength(localName)),u16(extra.length),Buffer.from(localName),extra,packed,
      ...(descriptor?[u32(0x08074b50),sizes]:[])]);
    local.push(entry);raw.set(name,entry);
    central.unshift(Buffer.concat([u32(0x02014b50),u16(20),...fields,sizes,u16(Buffer.byteLength(name)),
      u16(extra.length),u16(comment.length),Buffer.alloc(8),u32(at),Buffer.from(name),extra,comment]));
    at+=entry.length;
  }
  const bytes=Buffer.concat(central),comment=Buffer.from("Actual chapter archive • 章");
  const foot=Buffer.concat([u32(0x06054b50),u32(0),u16(entries.length),u16(entries.length),u32(bytes.length),u32(at),u16(comment.length),comment]);
  return {bytes:Buffer.concat([...local,bytes,foot]),raw,comment};
}
function create(file,extra=[]){
  const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
  const png=new PNG({width:300,height:240});
  png.data.fill(255);
  const buffer=PNG.sync.write(png);
  const a=archive([{name:"章/"},{name:"章/2.png",data:buffer,descriptor:true},
    {name:"章/10.png",data:buffer,store:true},{name:"章/notes.txt",data:Buffer.from("Conserver à tout prix.\n".repeat(300))},...extra]);
  fs.writeFileSync(file,a.bytes);
  return a;
}
module.exports={archive,create,crc32};
