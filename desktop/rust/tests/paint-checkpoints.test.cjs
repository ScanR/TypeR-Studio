"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Paint snapshots preserve distant marks, partial tiles and a backing image across history jumps",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
    if(!D.capturePaint)throw Error("No checkpoint support");
    const w=1701,h=1409,full=w*h*4,output=[];
    const capture=D.capturePaint;
    try{
      for(const backed of [false,true]){
        const bytes=[];
        let draws=0,released=0;
        D.capturePaint=(...params)=>{
          const copy=capture(...params);
          bytes.push(copy.bytes);
          const {draw,release}=copy;
          copy.draw=ctx=>{draws++;draw(ctx);};
          copy.release=()=>{released++;release();};
          return copy;
        };
        const doc=ops.newDocument({name:"Diagram",width:w,height:h,resolution:72,background:"#fff"});
        const bitmap=backed?PS.newCanvas(w,h):null;
        if(bitmap){
          const c=bitmap.getContext("2d");
          c.fillStyle="rgba(23,67,180,.7)";c.fillRect(0,0,w,h);
          c.fillStyle="#8f35e0";c.fillRect(519,760,131,75);
        }
        const layer=PS.newRaster("Strokes",{bitmap});
        PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
        const read=()=>new Uint32Array(PS.visualOf(doc.state.layers.at(-1),doc).canvas
          .getContext("2d").getImageData(0,0,w,h).data.buffer);
        const stroke=i=>{
          if(!ops.beginStroke(layer.id,{color:{red:125,green:i%256,blue:83},size:29,opacity:i%2?.42:1,hardness:100,erase:i%9===3}))
            throw Error("Stroke failed");
          const [x,y]=[[17,27],[w-35,h-18],[62,h-29],[w-21,23],[249,255]][i%5];
          ops.extendStroke(x+i%23,y+i%5);
          ops.extendStroke(x+38-i%7,y+49-i%41);
          ops.endStroke();
        };
        const same=(ref,message)=>{
          const now=read(),diff=ref.findIndex((v,i)=>v!==now[i]);
          if(diff!==-1)throw Error(message+" at "+diff+": "+ref[diff]+" vs "+now[diff]);
        };
        for(let i=0;i<128;i++)stroke(i);
        const saved=read();
        for(let i=0;i<40;i++)stroke(i+128);
        const latest=read(),head=doc.historyIndex;
        if(!latest.some((v,i)=>saved[i]!==v))throw Error("No additional strokes");
        ops.stepDoc(doc,head-40);same(saved,"Undo");
        ops.stepDoc(doc,head);same(latest,"Redo");
        ops.stepDoc(doc,head-40);same(saved,"Second undo");
        stroke(240);
        const branch=read();
        ops.undo();same(saved,"Branched undo");
        ops.redo();same(branch,"Branched redo");
        ops.closeDoc(doc);
        output.push({backed,full,draws,released,bytes});
      }
    }finally{D.capturePaint=capture;}
    return output;
  },null,60000);
  for(const sample of report){
    t.diagnostic(JSON.stringify(sample));
    assert.ok(sample.draws>=1&&sample.released>=1);
    assert.ok(sample.bytes.length>=2);
    assert.ok(sample.bytes.every(bytes=>sample.backed?bytes===sample.full:bytes>0&&bytes<sample.full/3));
  }
  assert.deepEqual(app.problems,[]);
});
