"use strict";
const {codes,words}=require("../tests/dictionary-fixture.cjs");
async function hyphen(lists){
  const hy=TypeRHyphenation;
  const start=performance.now();
  await Promise.all(lists.map(([code])=>hy.load(code)));
  const loadMs=performance.now()-start;
  const rows=[],at=performance.now();
  let checked=0;
  for(const [code,list]of lists){
    for(const word of list){
      rows.push(hy.patternCuts(word,code),hy.breakPoints(word,code),hy.breakPoints(word,code,true));
      checked++;
    }
  }
  const ms=performance.now()-at;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(rows)))),x=>x.toString(16).padStart(2,"0")).join("");
  return {checked,loadMs,ms,totalMs:loadMs+ms,hash};
}
module.exports="("+hyphen+")("+JSON.stringify(codes.map(language=>[language,words(language,true).slice(0,1200)]))+")";
