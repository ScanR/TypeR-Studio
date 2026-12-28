"use strict";
// Produce solid and independent 7z streams without using the Rust reader.
const {execFileSync}=require("node:child_process");
const {crc32}=require("./zip-fixture.cjs");
const buf=(...items)=>Buffer.concat(items.map(v=>typeof v==="number"?Buffer.of(v):v));
const u32=v=>{const b=Buffer.alloc(4);b.writeUInt32LE(v>>>0);return b;};
const u64=v=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(v));return b;};
const num=v=>v<128?Buffer.of(v):buf(255,u64(v));
function raw(method,bytes){
  if(method==="copy")return bytes;
  // A raw LZMA2 chunk with a dictionary reset is a standard stream.
  if(method==="store2"){
    const blocks=[];
    for(let i=0;i<bytes.length;i+=65536){
      const b=bytes.subarray(i,i+65536);
      blocks.push(buf(i?2:1,(b.length-1)>>8,b.length-1,b));
    }
    return buf(...blocks,0);
  }
  return execFileSync("python3",["-c",
    'import sys,lzma; sys.stdout.buffer.write(lzma.compress(sys.stdin.buffer.read(), format=lzma.FORMAT_RAW,filters=[{"id":lzma.FILTER_LZMA'+(method==="lzma"?1:2)+',"dict_size":1048576}]))'],
   {input:bytes,maxBuffer:64*1024*1024});
}
const codec=method=>method==="copy"?buf(1,1,0):method==="lzma"?buf(1,0x23,3,1,1,5,93,u32(1048576)):buf(1,0x21,0x21,1,16);
function build(streams,method,offset=0,badCRC){
  const checksum=kind=>b=>u32(crc32(b)^(badCRC===kind?1:0));
  const blocks=streams.map(group=>Buffer.concat(group));
  const compressed=blocks.map(group=>raw(method,group));
  const info=buf(6,num(offset),num(blocks.length),9,...compressed.map(b=>num(b.length)),
     10,1,...compressed.map(checksum("packed")),0,7,11,num(blocks.length),0,...blocks.map(()=>codec(method)),
     12,...blocks.map(b=>num(b.length)),10,1,...blocks.map(checksum("block")),0,8,13,...streams.map(g=>num(g.length)),9,
     ...streams.flatMap(g=>g.slice(0,-1).map(b=>num(b.length))),10,1,
     ...streams.flatMap(g=>g.length===1?[]:g.map(checksum("member"))),0,0);
  return {info,bytes:Buffer.concat(compressed)};
}
function seven(entries,{method="copy",solid=true,header,broken=false,badCRC}={}){
  const bodies=entries.filter(e=>e.data?.length).map(e=>e.data);
  const {info,bytes}=build(solid?[bodies]:bodies.map(b=>[b]),method,0,badCRC);
  const names=buf(0,...entries.map(e=>Buffer.from(e.name+"\0","utf16le")));
  const flags=Buffer.alloc(Math.ceil(entries.length/8));
  for(let i=0;i<entries.length;i++)if(!entries[i].data?.length)flags[i>>3]|=128>>(i%8);
  const head=buf(1,4,info,5,num(entries.length),14,num(flags.length),flags,17,num(names.length),names,0,0);
  const packed=header&&build([[head]],header,bytes.length);
  const at=packed?buf(bytes,packed.bytes):bytes;
  const next=packed?buf(0x17,packed.info):head;
  const start=buf(u64(at.length),u64(next.length),u32(crc32(next)));
  if(broken)at[0]^=1;
  return buf(0x37,0x7a,0xbc,0xaf,0x27,0x1c,0,4,u32(crc32(start)),start,at,next);
}
module.exports={seven};
