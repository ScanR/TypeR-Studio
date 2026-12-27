"use strict";
// Change an inactive page through the same editor operation used by
// chapter edits, including mask and selection history. Retain the newest
// undo entries and make sure a new edit discards the original redo branch.
module.exports=function history(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const canvas=(w,h)=>PS.newCanvas(w,h);
  const scene=ops.newDocument({name:"History.psd",width:1800,height:2400,resolution:72,background:"#ffffff"});
  let digest=0;
  const touch=x=>{digest=(Math.imul(digest,31)+x)>>>0;};
  function dig(doc){
    touch(doc.history.length);touch(doc.historyIndex);
    for(const entry of doc.history){
      touch(entry.state.layers.reduce((n,l)=>n+(l.dx||0)+(l.visible===false?19:0),0));
      touch(entry.state.selection?.mask?.alpha.length||0);
    }
  }
  function test(layers,count,mask){
    const doc={...scene,state:{...scene.state,layers},history:[],historyIndex:-1};
    const start=performance.now();
    for(let i=0;i<count;i++){
      const n=(i*17+2)%layers.length;
      const next=doc.state.layers.slice();
      const l=next[n];
      next[n]={...l,dx:(l.dx||0)+1,visible:i%9!==1};
      const changes={layers:next};
      if(i%4===0&&mask){
        changes.lastSelection=doc.state.selection;
        changes.selection={mask:{alpha:new Uint8Array(512*1024+i)}};
      }
      ops.changeDoc(doc,"Move",changes);
    }
    const push=performance.now()-start;
    dig(doc);
    const branch=performance.now();
    ops.stepDoc(doc,doc.historyIndex-40);
    for(let i=0;i<32;i++){
      const next=doc.state.layers.slice();
      next[3]={...next[3],dy:i,visible:i%4!==1};
      ops.changeDoc(doc,"Show", {layers:next});
    }
    const amend=performance.now()-branch;
    dig(doc);
    return {push,branch:amend,count,layers:layers.length,kept:doc.history.length};
  }
  const stamps=Array.from({length:400},(_,i)=>PS.newRaster("Layer "+i,{bitmap:canvas(88+(i%13),72+i%31),
    mask:i%4?undefined:{canvas:canvas(104,96)}}));
  const overlays=Array.from({length:40},(_,i)=>PS.newRaster("Ink "+i,{bitmap:canvas(396,277),
    paint:Array.from({length:12},(_,k)=>({t:"image",canvas:canvas(34+k,34)}))}));
  const regions=test(stamps,350,true);
  const ink=test(overlays,350,true);
  const regular=test(stamps.slice(0,6),750,false);
  return {ms:regions.push+ink.push+regular.push+regions.branch+ink.branch+regular.branch,regions,ink,regular,hash:digest.toString(16)};
};
