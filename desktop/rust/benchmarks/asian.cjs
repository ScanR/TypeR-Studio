"use strict";
module.exports=async function sample(make){
  const PS=TypeRPhotoshop;
  const source=await(await fetch("photoshop.js")).text();
  const first=source.indexOf("  const verticalOf ="),last=source.indexOf("  const kernBefore =",first);
  if(first<0||last<=first)throw Error("Typesetting primitives not available");
  const split=Function("CARRIED",source.slice(first,last)+"\nreturn splitLines;")(/[\p{M}ำຳ\uDC00-\uDFFF]/u);
  const documents=Array.from({length:460},(_,i)=>make(i+31,311));
  const large=make(31,8120);
  const rows=[],cuts=[];
  let positions=0;
  let start=performance.now();
  for(const item of documents){
    const text=item.textKey;
    cuts.push([Array.from(TypeRCJK.breaksOf(text)||[]),TypeRCJK.pairsOf(text)]);
    positions+=text.length;
  }
  const ms=performance.now()-start;
  start=performance.now();
  for(const item of documents)rows.push(split(item));
  const ranges=performance.now()-start;
  start=performance.now();rows.push(split(large));
  const dense=performance.now()-start;
  const summary=rows.map(lines=>lines.map(runs=>runs.map(r=>[r.text,r.style.id,r.vertical])));
  const data=new TextEncoder().encode(JSON.stringify([cuts,summary]));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),b=>b.toString(16).padStart(2,"0")).join("");
  return {ms,ranges,dense,positions,labels:large.textStyleRange.length,hash};
};
