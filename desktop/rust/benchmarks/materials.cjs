"use strict";
// The timing covers decompression and member selection, before decoding
// pictures or brushes. The source bytes have no dependency on local files.
const {seven}=require("../tests/seven-fixture.cjs");
const entries=[];
for(let index=0;index<60;index++){
  const data=Buffer.alloc(196608);
  for(let i=0;i<data.length;i++){
    const x=i%256,y=i>>>8;
    data[i]=(y%3===0?(x+4*y)%19<6?255:0:(x*3+y*17+index*11)&255);
  }
  entries.push({name:"Encres/planche-"+index+".clip",data});
}
const file=seven(entries,{method:"lzma2",solid:true,header:"lzma"});
async function materials(base64){
  const packed=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
  const source=await (await fetch("csp.js")).text();
  const CSP=new Function(source+"\nreturn self.TypeRCSP")();
  const started=performance.now();
  let items;
  if(window.TypeRDesktop?.readPackage){
    const packet=await TypeRDesktop.readPackage(packed,"materials");
    if(!packet)throw Error("No archive reader");
    items=packet.unpacked;
  }else{
    items=CSP.un7z(packed).map(item=>({name:item.name,bytes:item.bytes()}));
  }
  const elapsed=performance.now()-started;
  const bytes=await new Blob(items.flatMap(item=>[item.name,item.bytes])).arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  return {ms:elapsed,hash,count:items.length,packed:packed.length,size:bytes.byteLength};
}
module.exports="("+materials+")("+JSON.stringify(file.toString("base64"))+")";
