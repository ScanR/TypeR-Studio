"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {operators}=require("./layer-fixture.cjs");
const action=require("../benchmarks/actions.cjs");

async function cases(modes){
  const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
  await D.rasterReady;
  const w=347,h=323;
  let seed=127;
  const make=(width=w,height=h,software=false)=>{
    const canvas=PS.newCanvas(width,height);
    return canvas.getContext("2d",{willReadFrequently:software});
  };
  const paint=(ctx,x,y,width,height)=>{
    const part=ctx.createImageData(width,height);
    const words=new Uint32Array(part.data.buffer);
    for(let i=0;i<words.length;i++)words[i]=(seed=Math.imul(seed,1664525)+1013904223>>>0);
    ctx.putImageData(part,x,y);
    return ctx.canvas;
  };
  const src=[make(),make(w,h,true),make()];
  const areas=[[1,4,50,53],[6,9,92,55],[39,31,43,56]];
  const base=paint(make(),0,0,w,h);
  const old=make(),now=make(),oldSW=make(w,h,true),nowSW=make(w,h,true);
  let count=0,total=0,max=0,mismatch=0,raw=0;
  const errors=[];
  function compare(a,b,mode){
    const first=a.getImageData(0,0,w,h).data,second=b.getImageData(0,0,w,h).data;
    const alpha=(data,i)=>i%4===3?data[i]:Math.round(data[i]*data[i|3]/255);
    let peak=0;
    for(let i=0;i<first.length;i++){
      if(first[i]===second[i])continue;
      raw++;
      const d=Math.abs(alpha(first,i)-alpha(second,i));
      if(d)mismatch++;
      peak=Math.max(peak,d);
    }
    if(peak>1)errors.push([mode,peak]);
    max=Math.max(max,peak);
    count++;total+=first.length;
  }
  for(const [i,mode] of modes.entries())for(const software of [false,true])for(const keep of [false,true]){
    const [a,b]=software?[oldSW,nowSW]:[old,now];
    const rect=i%3===0?{left:10,top:15,right:91,bottom:66}:i%3===1?{left:-51,top:-17,right:w+70,bottom:h+8}:null;
    const rows=src.map((ctx,j)=>{
      const [u,v,width,height]=areas[j],x=[-11,6,12][j],y=[14,-8,3][j];
      const canvas=paint(ctx,u,v,width,height);
      const patch=D.paintBounds([{t:"fill",clip:{x:u,y:v,width,height}}],x,y);
      return {x,y,canvas,patch,alpha:[.543,.111,.985][j],blend:j===1?mode:j===0?"source-over":"multiply",static:false};
    });
    if(!keep&&i%2===0)rows.unshift({canvas:base,x:0,y:0,alpha:1,blend:"source-over",static:true});
    const clip=rect||{left:0,top:0,right:w,bottom:h};
    for(const c of [a,b]){
      c.clearRect(0,0,w,h);
      c.fillStyle="#7482af76";c.fillRect(0,0,w,h);
      if(!keep)c.clearRect(clip.left,clip.top,clip.right-clip.left,clip.bottom-clip.top);
    }
    for(const r of rows){
      if(r.canvas===base){
        a.save();a.beginPath();a.rect(clip.left,clip.top,clip.right-clip.left,clip.bottom-clip.top);a.clip();
        a.drawImage(base,0,0);a.restore();
      }else if(!D.composeLayer(a,r.canvas,r.x,r.y,r.blend,r.alpha,clip))throw Error("Reference");
    }
    if(!D.paintPatches(b,rows,keep,rect))throw Error("No patch "+mode);
    compare(a,b,mode);
  }
  const doc=ops.newDocument({name:"Real.psd",width:w,height:h,resolution:72,background:"#ffffff"});
  const white=doc.state.layers[0],parts=[
    {t:"fill",clip:{x:13,y:14,width:65,height:41},color:{r:20,g:147,b:223}},
    {t:"fill",clip:{x:29,y:31,canvas:paint(make(23,54),0,0,23,54)},color:{r:118,g:61,b:192}},
    {t:"image",x:17,y:22,canvas:paint(make(73,51),0,0,73,51)},
    {t:"pixels",pieces:[{x:22,y:15,canvas:paint(make(67,51),0,0,67,51)},{x:64,y:78,canvas:paint(make(4,15),0,0,4,15)}]},
    {t:"patch",source:{x:23,y:67,canvas:paint(make(34,16),0,0,34,16)}},
    {t:"fill",erase:true,clip:{x:35,y:21,width:32,height:18}}
  ];
  const layer={id:PS.newId(),name:"R",kind:"raster",opacity:.437,visible:true,bitmap:null,blend:"multiply"};
  const stack=D.paintStack,patches=D.paintPatches;
  let accelerated=0;
  D.paintPatches=(...args)=>{
    const hit=patches(...args);
    if(hit)accelerated++;
    return hit;
  };
  for(let i=0;i<24;i++){
    const dx=[0,-14,23,7][i%4],dy=[-14,-3,19,0][i%4];
    const top={...layer,dx,dy,paint:parts.slice(0,1+i%parts.length)};
    ops.setLayers([white,top],"Overlay",{activeIds:[top.id]});
    doc.live=i%2?{ids:new Set([top.id]),dx:4.7,dy:-3.8}:null;
    D.paintStack=null;PS.paintDoc(doc,old);
    D.paintStack=stack;PS.paintDoc(doc,now);
    compare(old,now,i);
  }
  D.paintPatches=patches;
  doc.live=null;ops.closeDoc(doc);
  const guard=[[],[{t:"stroke"}],[{t:"gradient"}],[{t:"pixels",pieces:[]}],[{t:"fill",clip:{x:.5,y:1,width:1,height:1}}],
    [{t:"image",x:0,y:0}],Array(129).fill(parts[1])].filter(ops=>D.paintBounds(ops,0,0)).length;
  return {count,total,mismatch,raw,max,errors,accelerated,guard};
}
test("Clipped patch stacks", {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(cases,operators);
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.guard,0);
  assert.equal(report.accelerated,24);
  assert.equal(report.count,96);
  assert.deepEqual(report.errors,[]);
  const tally=await app.evaluate(async source=>{
    const D=TypeRDesktop,previous=D.paintPatches;
    let hits=0,read=0,written=0;
    const get=CanvasRenderingContext2D.prototype.getImageData,put=CanvasRenderingContext2D.prototype.putImageData;
    D.paintPatches=(...args)=>{
      CanvasRenderingContext2D.prototype.getImageData=function(...args){
        read+=args[2]*args[3];
        return get.apply(this,args);
      };
      CanvasRenderingContext2D.prototype.putImageData=function(...args){
        written+=args[0].width*args[0].height;
        return put.apply(this,args);
      };
      try{const hit=previous(...args);if(hit)hits++;return hit;}
      finally{CanvasRenderingContext2D.prototype.getImageData=get;CanvasRenderingContext2D.prototype.putImageData=put;}
    };
    try{return {result:await (0,eval)("("+source+")()"),hits,read,written};}
    finally{D.paintPatches=previous;}
  },action.toString());
  t.diagnostic(JSON.stringify(tally));
  assert.equal(tally.result.hash,"bd801e6a");
  assert.ok(tally.hits>=3);
  assert.ok(tally.written<=tally.hits*540*610/4);
  assert.deepEqual(app.problems,[]);
});
