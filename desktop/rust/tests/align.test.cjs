"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict");
const test=require("node:test");
test("Automatic alignment, crop coordinates, masks and subpixel refinement",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  await page.evaluate(()=>{
    let seq=0;
    const worker=new Worker("align-worker.js");
    const reference=(type,payload)=>new Promise((resolve,reject)=>{
      const id=++seq,steps=[];
      worker.onmessage=({data})=>{
        if(data.id!==id)return;
        if(data.progress!==undefined){steps.push(data.progress);return;}
        if(data.error)reject(new Error(data.error));
        else resolve({result:data.result,steps});
      };
      worker.onerror=e=>reject(new Error(e.message));
      worker.postMessage({type,id,payload});
    });
    let seed=349891;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed>>>24;};
    window.checkWarp=async({width,height,matrix,x,y,fill})=>{
      const data=Uint8Array.from({length:4*width*height},(_,i)=>i%4!==3?random():[0,255,1,254,127,random()][random()%6]).buffer;
      const payload={width,height,matrix,x,y,fill,data};
      const {result:expected}=await reference("warp",payload);
      const actual=await TypeRDesktop.align("warp",payload);
      if(!actual)throw Error("No native result");
      const [a,b]=[actual,expected].map(r=>new Uint8Array(r.data));
      const i=b.findIndex((v,i)=>a[i]!==v);
      if(a.length!==b.length||i>=0)throw Error(JSON.stringify({i,a:a[i],b:b[i],delta:a.reduce((m,v,i)=>Math.max(m,Math.abs(v-b[i])),0),different:a.reduce((s,v,i)=>s+(v!==b[i]),0)}));
      delete actual.data;delete expected.data;
      return {actual,expected};
    };
    // Vary both the geometric transforms and the amount of overlap.
    window.checkAlign=async({projection,mode,width=273,height=223})=>{
      const canvas=document.createElement("canvas");
      canvas.width=width;canvas.height=height;
      const c=canvas.getContext("2d");
      c.fillStyle="#eee";c.fillRect(0,0,width,height);
      let value=123;
      const next=()=>{value=(Math.imul(value,1664525)+1013904223)>>>0;return value/4294967296;};
      for(let k=0;k<Math.min(3500,Math.floor(width*height/220));k++){
        const x=next()*width,y=next()*height,r=next()*11+2;
        c.fillStyle="hsl("+Math.floor(next()*360)+"deg 48% "+(next()*75+5)+"%)";
        if(k%2){c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();}
        else c.fillRect(x,y,r+3,r*0.52);
      }
      const layer=(id,x,y,fixed=false)=>({id,x,y,width,height,fixed,data:c.getImageData(0,0,width,height).data.buffer});
      const original=layer("base",3,6,mode!=="three");
      const layers=[original];
      const warp=async(matrix,id,x,y)=>{
        const {result}=await reference("warp",{...original,matrix,x:0,y:0});
        layers.push({...result,id,x:x+result.left,y:y+result.top,fixed:false});
      };
      if(mode==="unrelated"){c.fillStyle="#fff";c.fillRect(0,0,width,height);layers.push(layer(2,0,0));}
      if(mode==="offset"||mode==="three")layers.push(layer(3,-4,-1));
      if(mode==="cropped"){
        c.clearRect(0,0,width*.21,height);c.clearRect(width*.74,height*.8,width*.26,height*.25);
        layers.push(layer("cropped",9,-11));
      }
      if(mode==="three")await warp([1,0,3.55,0,1,-1.7,0,0,1],"other",-5,2);
      if(mode==="rotated")await warp([1.019,-.027,3.15,.027,1.019,-2.3,0,0,1],"turned",8,-2);
      if(mode==="scaled")await warp([1.064,0,-.8,0,1.064,7.3,0,0,1],11,-1,3);
      if(mode==="projected")await warp([1.002,-.018,2.1,.008,.997,2.4,.000054,-.000036,1],"photo",-7,13);
      if(mode==="locked"){layers.push(layer(4,9,-11,true));layers.push(layer(8,-5,9,false));}
      const payload={layers,projection};
      const {result:expected,steps:wanted}=await reference("analyse",payload);
      const steps=[];
      const actual=await TypeRDesktop.align("analyse",payload,v=>steps.push(v));
      if(!actual)throw Error("Native alignment returned no result");
      return {actual,expected,steps,wanted};
    };
  });
  const matrix=[
    [1,0,0,0,1,0,0,0,1],[1,0,-1.5,0,1,2.55,0,0,1],
    [.907,-.195,3.1,.208,1.031,-4.2,0,0,1],
    [1.12,-.12,-3,.014,.991,-3,.0011,-.00083,1],
  ];
  for(const [w,h] of [[1,1],[1,67],[43,51],[215,141]])for(const [i,m]of matrix.entries()){
    await t.test("warp "+w+"×"+h+" transformation "+i,async()=>{
      for(const fill of [null,0,255,131]){
        const {actual,expected}=await page.evaluate(arg=>checkWarp(arg),{width:w,height:h,x:-4,y:3,fill,matrix:m});
        assert.deepEqual(actual,expected);
      }
    });
  }
  for(const [mode,projection,width,height]of [
    ["offset","reposition"],["three","auto"],["rotated","collage"],["projected","perspective"],["unrelated","auto"],
    ["rotated","auto"],["scaled","reposition"],["cropped","auto"],["locked","reposition"],["cropped","auto",571,481],
    ["projected","auto",443,364],["rotated","perspective",390,389],["offset","auto",12,16],
    ...(process.env.TYPER_LARGE_TESTS?[["cropped","auto",2117,1741]]:[])
  ]){
    await t.test([mode,projection,width,height].filter(Boolean).join(" "),async()=>{
      const {actual,expected,steps,wanted}=await page.evaluate(arg=>checkAlign(arg),{mode,projection,width,height},90000);
      const {moves,...a}=actual,{moves:ref,...b}=expected;
      assert.deepEqual(a,b);
      assert.equal(moves.length,ref.length);
      if(mode==="unrelated"||width===12)assert.ok(a.failed.length);
      else assert.ok(moves.length,"Fixture should register "+JSON.stringify(actual));
      assert.deepEqual(steps,wanted);
      for(const [i,m]of moves.entries()){
        assert.equal(m.id,ref[i].id);assert.deepEqual(m.shift,ref[i].shift);
        if(m.matrix){
          const error=Math.max(...m.matrix.map((v,j)=>Math.abs(v-ref[i].matrix[j])));
          assert.ok(error<1e-6,JSON.stringify({error,actual:m.matrix,expected:ref[i].matrix}));
        }
      }
    });
  }
  assert.deepEqual(page.problems,[]);
});
test("Auto-Align Layers applies one reversible edit to the unlocked layer",async t=>{
  const work=workspace(),page=await launch(work);
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  const r=await page.evaluate(async()=>{
    const PS=TypeRPhotoshop;
    const doc=PS.ops.newDocument({name:"align",width:420,height:540,resolution:72,background:"#ffffff"});
    const original=PS.newCanvas(360,480);
    const c=original.getContext("2d");
    c.fillStyle="white";c.fillRect(0,0,360,480);
    let seed=5;
    const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
    for(let i=0;i<620;i++){
      c.fillStyle="rgb("+Math.floor(rand()*240)+",23,"+Math.floor(rand()*220)+")";
      c.fillRect(Math.floor(rand()*360),Math.floor(rand()*480),1+rand()*22,2+rand()*15);
    }
    const fixed=PS.newRaster("Base",{bitmap:original,locked:true,left:3,top:4});
    const copy=PS.newCanvas(360,480);copy.getContext("2d").drawImage(original,0,0);
    const moving=PS.newRaster("Moved",{bitmap:copy,left:16,top:24});
    PS.commitEdit(doc,"Add",{layers:[fixed,moving],activeIds:[fixed.id,moving.id]});
    let used=0;
    const align=TypeRDesktop.align;
    TypeRDesktop.align=(...args)=>{++used;return align(...args);};
    const progress=[];
    const state=()=>doc.state.layers.map(l=>[l.left,l.top,l.locked===true]);
    const before=state();
    const result=await PS.ops.autoAlignLayers("reposition",v=>progress.push(v));
    const after=state();
    const undo=PS.ops.undo(),undone=state(),redo=PS.ops.redo(),redone=state();
    return {result,used,before,after,undo,undone,redo,redone,progress};
  });
  assert.equal(r.used,1);
  assert.deepEqual(r.result,{moved:1,failed:0,resized:0,total:2});
  assert.equal(r.progress.at(-1),100);
  assert.deepEqual(r.before,[[3,4,true],[16,24,false]]);
  assert.deepEqual(r.after,[[3,4,true],[3,4,false]]);
  assert.ok(r.undo&&r.redo);
  assert.deepEqual(r.undone,r.before);
  assert.deepEqual(r.redone,r.after);
  assert.deepEqual(page.problems,[]);
});
