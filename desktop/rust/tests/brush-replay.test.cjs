"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const webkit={skip:process.platform==="win32"};
test("Rust brush compositing reuses the saved ink region and batches replay",webkit,async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const fixture=async spec=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,{ops}=PS,w=spec.long?1920:789,h=spec.long?1579:588;
    await D.rasterReady;
    const c=PS.newCanvas(w,h),g=c.getContext("2d",{willReadFrequently:true});
    const ground=g.createImageData(w,h);
    for(let i=0;i<ground.data.length;i+=4){
      const k=i/4;
      ground.data[i]=k%119;
      ground.data[i+1]=k*13;
      ground.data[i+2]=185;
      ground.data[i+3]=(k*71>>6)%256;
    }
    if(!spec.blank)g.putImageData(ground,0,0);
    const pixels=c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    const stage=ops.newDocument({name:"Round",width:w,height:h,resolution:72});
    const prototype=CanvasRenderingContext2D.prototype,get=prototype.getImageData,put=prototype.putImageData;
    const replay=D.strokeReplay;
    let reads=0,writes=0,large=0;
    try{
      const paper=PS.newRaster("Ink",{...(spec.blank?{}:{bitmap:c}),dx:spec.offset?-19:0,dy:spec.offset?33:0});
      PS.commitEdit(stage,"Layer",{layers:stage.state.layers.concat(paper),activeIds:[paper.id]});
      let seed=1617;
      const rand=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
      const count=spec.long?750:155,steps=spec.long?140:19;
      const area=()=>{
        let v=PS.visualOf(stage.state.layers.at(-1),stage);
        return v&&v.canvas?pixels(v.canvas):null;
      };
      const same=(a,b)=>a?.length!==b?.length?-2:a?a.findIndex((v,i)=>v!==b[i]):-1;
      const trace=()=>{
        reads=writes=large=0;
        prototype.getImageData=function(...args){
          if(this.canvas.width>=w){reads++;if(args[2]*args[3]>1024*1024)large++;}
          return get.apply(this,args);
        };
        prototype.putImageData=function(...args){
          if(this.canvas.width>=w)writes++;
          return put.apply(this,args);
        };
      };
      const reset=()=>{
        prototype.getImageData=get;
        prototype.putImageData=put;
        return {reads,writes,large};
      };
      if(spec.selection){
        const selection=new Uint8Array(w*h);
        for(let i=0;i<h;i++)selection.fill(1,i*w+125+i%23,i*w+300-i%31);
        ops.quietSelection(ops.maskSelection(selection,w,h,0,0),"Fence");
      }
      trace();
      for(let j=0;j<count;j++){
        const color={red:rand(256),green:rand(256),blue:rand(256)};
        const size=spec.long?3:spec.tiny?1:j%22===0?122:rand(23)+4.5;
        let x=spec.long?190+j%100:112+rand(170),y=spec.long?200:72+rand(86);
        if(spec.scatter&&j%10<3){x=rand(w+34)-17;y=rand(h+34)-17;}
        if(!ops.beginStroke(paper.id,{color,size,opacity:spec.long?1:(rand(98)+2)/100,hardness:spec.long?100:j%3===0?100:rand(91),erase:j%11===10}))throw Error("begin");
        if(spec.atop&&j%3===0)stage.liveStroke.op.atop=true;
        for(let i=0;i<steps;i++){
          ops.extendStroke(x+i*1.268,y+.822*i+(spec.long?0:Math.sin(i*.41)*22),{time:i*3});
          if(spec.preview&&j%2&&i%7===1)PS.visualOf(stage.state.layers.at(-1),stage);
        }
        ops.endStroke();
      }
      const live=reset(),layer=stage.state.layers.at(-1);
      const ref=area();
      const run=()=>{
        const other=PS.newRaster("Replay",{...layer,id:PS.newId()});
        trace();
        const t=performance.now();
        const v=PS.visualOf(other,stage),ms=performance.now()-t;
        const stack=reset();
        const got=pixels(v.canvas),at=same(ref,got);
        return {stack,ms,at,...(at===-1?{}:{expected:ref[at],actual:got[at]})};
      };
      const batch=run();D.strokeReplay=undefined;
      const single=run();D.strokeReplay=replay;
      for(let i=0;i<6;i++)ops.undo();
      for(let i=0;i<6;i++)ops.redo();
      const redo=same(ref,area());
      return {pixels:ref.length/4,count,live,batch,single,redo};
    }finally{
      D.strokeReplay=replay;
      prototype.getImageData=get;prototype.putImageData=put;
      ops.closeDoc(stage);
    }
  };
  const specs=[{},{blank:true},{tiny:true,scatter:true},{offset:true,preview:true},
    {selection:true,preview:true},{scatter:true,offset:true,atop:true,preview:true}];
  if(process.env.TYPER_LARGE_TESTS)specs.push({long:true,blank:true});
  for(const s of specs)await t.test(JSON.stringify(s),async t=>{
    const r=await app.evaluate(fixture,s,90000);
    t.diagnostic(JSON.stringify(r));
    assert.equal(r.batch.at,-1);
    assert.equal(r.single.at,-1);
    assert.equal(r.redo,-1);
    assert.ok(r.batch.stack.reads<r.single.stack.reads);
    assert.equal(r.batch.stack.large,0);
    if(!s.preview&&!s.tiny)assert.ok(r.live.reads<=r.count+30);
    if(s.long)assert.ok(r.batch.stack.reads<=5);
  });
  assert.deepEqual(app.problems,[]);
});
