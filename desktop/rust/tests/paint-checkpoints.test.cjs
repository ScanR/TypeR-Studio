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
        const surfaces=new Set();
        D.capturePaint=(...params)=>{
          surfaces.add(params[0].canvas);
          const copy=capture(...params);
          bytes.push(copy.bytes);
          const {draw,release}=copy;
          copy.draw=ctx=>{surfaces.add(ctx.canvas);draws++;draw(ctx);};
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
        output.push({backed,full,draws,released,bytes,surfaces:surfaces.size});
      }
    }finally{D.capturePaint=capture;}
    return output;
  },null,60000);
  for(const sample of report){
    t.diagnostic(JSON.stringify(sample));
    assert.ok(sample.draws>=1&&sample.released>=1);
    assert.ok(sample.bytes.length>=2);
    assert.equal(sample.surfaces,1,"Reallocated the complete sheet");
    assert.ok(sample.bytes.every(bytes=>sample.backed?bytes===sample.full:bytes>0&&bytes<sample.full/20));
  }
  assert.deepEqual(app.problems,[]);
});

test("Software checkpoints cover the outer pixel of tiny strokes on partial tiles",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
    const w=793,h=785,colors={red:73,green:116,blue:245};
    const sizes=[.5,1,1.25,1.7,2.1,3.8,13.2,38];
    const saved=D.capturePaint,stats={checks:0,tight:0,tests:0};
    D.capturePaint=(...params)=>{
      const capture=saved(...params);
      if(!capture)throw Error("Missing CPU snapshot");
      const [ctx]=params;
      const seen=ctx.getImageData(0,0,w,h).data;
      const copy=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      capture.draw(copy);
      const data=copy.getImageData(0,0,w,h).data;
      const bad=seen.findIndex((v,i)=>v!==data[i]);
      if(bad!==-1)throw Error("Snapshot "+stats.checks+" differed at "+(bad>>2)%w+","+Math.floor(bad/(4*w))+": "+seen[bad]+" vs "+data[bad]);
      if(capture.boxes)stats.tight++;
      stats.checks++;
      return capture;
    };
    try{
      for(const size of sizes){
        const doc=ops.newDocument({name:"Border",width:w,height:h,resolution:72});
        const layer=PS.newRaster("Strokes");
        ops.setLayers([layer],"Draw",{activeIds:[layer.id]});
        for(let i=0;i<80;i++){
          const base=[0,255,256,512,768][i%5];
          const x=base+((i*3)%17-8)/8,y=768-(i%4)*256+(i%13-6)/8;
          if(!ops.beginStroke(layer.id,{color:colors,size,opacity:i%2?.37:1,hardness:i%3?34:100,erase:i%7===2}))throw Error("Stroke failed");
          ops.extendStroke(x,y);ops.extendStroke(x+5.25,y+3.75);ops.endStroke();
        }
        const paint=doc.state.layers.at(-1).paint;
        if(!paint.length)throw Error("No saved points");
        const copy=PS.newRaster("Replayed",{paint:paint.slice()});
        PS.visualOf(copy,doc);
        const head=doc.historyIndex;
        ops.stepDoc(doc,head-39);
        PS.visualOf(doc.state.layers.at(-1),doc);
        ops.stepDoc(doc,head);
        PS.visualOf(doc.state.layers.at(-1),doc);
        ops.closeDoc(doc);
        stats.tests++;
      }
    }finally{D.capturePaint=saved;}
    return stats;
  },null,90000);
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.tests,8);
  assert.ok(report.checks>=48&&report.tight>=40);
  assert.deepEqual(app.problems,[]);
});
