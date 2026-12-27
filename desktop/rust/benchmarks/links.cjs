"use strict";
// Simulated edits within a chapter. The actual command picks rows for
// the pasted text and reconciles links after a page header was inserted.
module.exports=async function links(){
  const src=await(await fetch("./lettering.js")).text();
  const a=src.indexOf("  let store;"),b=src.indexOf("  let scriptPanel;",a);
  if(a<0||b<=a)throw Error("Script helpers moved");
  const lines=Array.from({length:9000},(_,i)=>{
    const text=i%60===0?"Page "+i/60:i%29===0?"D'accord !":"À la pro-\rchaine. Regarde, c'est la bulle "+i+" !";
    return {text,rawText:(i%4?"":"OC:: ")+text,isPage:i%60===0,ignore:i%41===0};
  });
  const state={currentTabId:4,currentLineIndex:0,lines};
  const get=Function("window","host","group","writable","textOf","state",src.slice(a,b)+
    "\nstore={getState:()=>state};return {indexOf,bindPaste};");
  const api=get({TypeRQuickLettering:()=>null,TypeRDesktop:window.TypeRDesktop},{},null,null,l=>l.text,state);
  const actual=lines.filter(l=>!l.isPage&&!l.ignore);
  const pages=Array.from({length:96},(_,i)=>Array.from({length:32},(_,j)=>{
    const line=actual[(137*i+503*j)%actual.length];
    return {text:line.text.replace(/-\r/g,"").replace("Regarde,","\rRegarde,\r")};
  }));
  const time=performance.now();
  for(const rows of pages)api.bindPaste(rows);
  const bound=performance.now();
  state.lines=[{text:"Page 1",isPage:true,rawText:"## Page 1"},...lines];
  let hash=0,total=0;
  for(let n=0;n<4;n++)for(const layers of pages)for(const l of layers){
    const row=api.indexOf(state,l.scriptLine);
    if(row>=0)total++;
    hash=(Math.imul(hash,113)+Math.max(-1,row))>>>0;
  }
  const done=performance.now();
  if(total<11000)throw Error("Pasted lines lost");
  return {ms:done-time,bindMs:bound-time,lookupMs:done-bound,total,hash:hash.toString(16)};
};
