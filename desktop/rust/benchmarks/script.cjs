"use strict";
// Simulate moving between panels near the end of a long script. Time the
// status line calculation separately from reading storage and painting.
module.exports=async function script(){
  const src=await (await fetch("./app.js")).text();
  const a=src.indexOf("  const pageOfHeading = "),b=src.indexOf("  const statusTyper = ",a);
  if(a<0||b<=a)throw Error("Script helper moved");
  const lines=Array.from({length:12288},(_,i)=>{
    if(i%57===0)return "### **[Page "+(1+i/57)+" : Suite]**";
    if(i%9===1)return "## mise en page";
    if(i%19===0)return "";
    return (i%2?"//:":"OC::")+" <b>A droite</b>, regarde bien la case "+i+" !";
  });
  const tab={id:"main",currentLineIndex:0,text:lines.join("\n")};
  const storage={tabs:[tab],currentTabId:tab.id,currentStyleId:"dialogue",
    styles:[{id:"dialogue",name:"Bulle",prefixes:["OC:","OC::","!","SFX:"]}],
    ignoreTags:["<b>","</b>","[b]","[/b]"],ignoreLinePrefixes:["##","IGNORE:"]};
  const line=Function("readPanelStorage",src.slice(a,b)+"return typerLine;")(()=>storage);
  const items=[];
  const move=i=>{tab.currentLineIndex=i;items.push(line());};
  const t=performance.now();
  move(lines.length-1);
  const v=performance.now();
  for(let i=0;i<96;i++)move(lines.length-105+i);
  const w=performance.now();
  for(let i=0;i<6;i++){
    lines[lines.length-20+i]="Page "+(320+i);
    tab.text=lines.join("\n");
    move(lines.length-1);
  }
  const editing=performance.now()-w;
  const data=JSON.stringify(items);
  let hash=0;
  for(let i=0;i<data.length;i++)hash=Math.imul(hash,33)+data.charCodeAt(i)>>>0;
  if(items.at(-1)?.page!==325)throw Error("Page not updated");
  return {first:v-t,next:w-v,editing,lines:lines.length,positions:items.length,hash:hash.toString(16)};
};
