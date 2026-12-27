"use strict";
// Reuse only the existing archive. The small sidecar records ranges
// in that file, not a second set of compressed copies. Each hit must
// decode to exactly today's input, including a locale group's ordering.
const fs=require("node:fs"),path=require("node:path"),z=require("node:zlib");
const crypto=require("node:crypto");
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("base64");
module.exports=function previous(out,name,quality){
  const archive=path.join(out,name);
  const index=archive+".index";
  const config=[quality,process.versions.brotli,process.versions.node].join("/");
  let book,packed;
  try{
    const stored=JSON.parse(fs.readFileSync(index,"utf8"));
    if(stored.config===config&&stored.ranges&&fs.statSync(archive).size<=80*1024*1024){
      packed=fs.readFileSync(archive);
      book=stored.ranges;
    }
  }catch{ /* First build or interrupted write */ }
  const ranges=Object.create(null);
  return {
    lookup(bytes){
      if(!book||!bytes.length)return;
      const item=book[hash(bytes)];
      if(!Array.isArray(item))return;
      const [offset,length,digest]=item;
      if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||
          length<=0||offset+length>packed.length)return;
      const part=packed.subarray(offset,offset+length);
      if(hash(part)!==digest)return;
      try{
        if(z.brotliDecompressSync(part,{maxOutputLength:bytes.length}).equals(bytes))return part;
      }catch{ /* Stale bytes, rebuild this block */ }
    },
    record(bytes,encoded,offset=0){
      ranges[hash(bytes)]=[offset,encoded.length,hash(encoded)];
    },
    finish(){fs.writeFileSync(index,JSON.stringify({config,ranges}));}
  };
};
module.exports.store=function store(out,name,quality,raw,head){
  const cache=module.exports(out,name,quality);
  const encoded=cache.lookup(raw)||z.brotliCompressSync(raw,{params:{[z.constants.BROTLI_PARAM_QUALITY]:quality}});
  cache.record(raw,encoded,head?.length||0);
  fs.writeFileSync(path.join(out,name),head?Buffer.concat([head,encoded]):encoded);
  cache.finish();
};
