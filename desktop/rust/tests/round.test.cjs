"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Round brush coverage in previews, history and replayed paint",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const fixture=async spec=>{
    const PS=TypeRPhotoshop,{ops}=PS,w=spec.width||779,h=spec.height||519;
    const run=step=>{
      const doc=ops.newDocument({name:"Round",width:w,height:h,resolution:72});
      try{
        const layer=PS.newRaster("Ink",{dx:spec.layerOrigin?-77:0,dy:spec.layerOrigin?28:0});
        if(spec.base){
          const c=PS.newCanvas(w,h),ctx=c.getContext("2d");
          const paint=ctx.createImageData(w,h);
          for(let i=0;i<paint.data.length;i+=4){
            const k=i>>>2;
            paint.data[i]=k%111;
            paint.data[i+1]=k%37;
            paint.data[i+2]=193;
            paint.data[i+3]=k%255;
          }
          ctx.putImageData(paint,0,0);
          layer.bitmap=c;
        }
        PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
        if(spec.clip==="rect")ops.rectangle(101,38,w-131,h-97);
        if(spec.clip==="fence"){
          const m=new Uint8Array(w*h);
          for(let y=0;y<h;y++)m.fill(1,y*w+11+y%81,y*w+w-107+y%21);
          ops.quietSelection(ops.maskSelection(m,w,h,0,0),"Fence");
        }
        const shot=l=>{
          const v=PS.visualOf(l,doc);
          if(!v)return new Uint32Array(w*h);
          return new Uint32Array(v.canvas.getContext("2d").getImageData(-v.x,-v.y,w,h).data.buffer);
        };
        const before=shot(layer);
        if(!ops.beginStroke(layer.id,{color:{red:185,green:225,blue:83},size:spec.size,opacity:spec.opacity,hardness:spec.hardness??100,erase:spec.erase}))throw Error("begin");
        const native=!!doc.liveStroke.round;
        for(let i=0;i<(spec.points||96);i++){
          const x=w*.5+Math.sin(.21*i)*w*.45,y=h*.5+Math.cos(.17*i)*h*.47;
          ops.extendStroke(x,y,{time:i*3});
          if(step&&i%step===0){
            const art=PS.visualOf(layer,doc);
            art.canvas.getContext("2d").getImageData(Math.round(x)-art.x,Math.round(y)-art.y,1,1);
            if(spec.live&&i&&i%300===0){
              const partial={...doc.liveStroke.op,points:doc.liveStroke.op.points.slice()};
              const a=shot(layer),b=shot(PS.newRaster("Intermediate",{...layer,id:PS.newId(),paint:[partial]}));
              const index=a.findIndex((v,j)=>v!==b[j]);
              if(index>=0)throw Error("Live stroke "+JSON.stringify([i,index,a[index],b[index]]));
            }
          }
        }
        ops.endStroke();
        const final=doc.state.layers.at(-1),image=shot(final);
        const redo=shot(PS.newRaster("Replay",{...final,id:PS.newId()}));
        const first=(x,y)=>x.findIndex((v,i)=>y[i]!==v);
        let at=first(image,redo);
        if(at>=0)throw Error("replayed "+JSON.stringify([at,image[at],redo[at]]));
        ops.undo();
        if(first(before,shot(doc.state.layers.at(-1)))>=0)throw Error("undo");
        ops.redo();
        if(first(image,shot(doc.state.layers.at(-1)))>=0)throw Error("redo");
        return {image,native};
      }finally{ops.closeDoc(doc);}
    };
    const a=run(0),b=run(spec.step||11);
    const i=a.image.findIndex((v,i)=>b.image[i]!==v);
    if(i>=0)throw Error("coalesced "+JSON.stringify([i,a.image[i],b.image[i]]));
    return {native:a.native&&b.native,pixels:a.image.length};
  };
  assert.ok(await app.evaluate(()=>TypeRDesktop.rasterReady));
  for(const size of [1,5,21.5,118]){
    for(const clip of [null,"rect","fence"]){
      for(const opacity of [1,.51]){
        const spec={size,clip,opacity,layerOrigin:size!==5,erase:size===118,base:size>10};
        await t.test(JSON.stringify(spec),async()=>{
          const result=await app.evaluate(fixture,spec,45000);
          assert.equal(result.native,true);
        });
      }
    }
  }
  for(const [size,hardness]of [[1,1],[9,0],[21.5,72],[88,45],[117,99]]){
    for(const opacity of [1,.37]){
      const spec={size,hardness,opacity,layerOrigin:true,base:true,clip:size===9?"rect":null,step:5};
      await t.test(JSON.stringify(spec),async()=>assert.ok((await app.evaluate(fixture,spec,45000)).native));
    }
  }
  for(const hardness of [100,31]){
    const spec={size:47,opacity:.57,hardness,width:504,height:361,points:1201,step:6,live:true,base:true,
      layerOrigin:true,clip:hardness===100?"fence":null};
    await t.test("Long overlapping stroke, intermediate pixels, undo and replay at hardness "+hardness,async()=>{
      assert.ok((await app.evaluate(fixture,spec,60000)).native);
    });
  }
  if(process.env.TYPER_LARGE_TESTS==="1"){
    for(const spec of [{size:337,width:2801,height:2561,opacity:.46,base:true,layerOrigin:true,points:155,step:16},
        {size:1033,width:2240,height:1646,opacity:1,base:false,points:24,step:2}]){
      await t.test(JSON.stringify(spec),async()=>{
        assert.ok((await app.evaluate(fixture,spec,120000)).native);
      });
    }
  }
  assert.deepEqual(app.problems,[]);
});

test("A long preview over blank undo tiles does not read them and still restores painted ones",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const PS=TypeRPhotoshop,{ops}=PS,w=1093,h=773;
    if(!TypeRDesktop.pixelUndo)return null;
    await TypeRDesktop.rasterReady;
    const doc=ops.newDocument({name:"Blank",width:w,height:h,resolution:72});
    const layer=PS.newRaster("Ink"),id=layer.id;
    PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[id]});
    const active=()=>doc.state.layers.at(-1);
    const shot=async target=>{
      const v=PS.visualOf(target,doc),img=v.canvas.getContext("2d").getImageData(-v.x,-v.y,w,h);
      return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",img.data)));
    };
    const stroke=(startX,size,hardness,color)=>{
      if(!ops.beginStroke(id,{color,size,opacity:.59,hardness})||!doc.liveStroke.round)throw Error("No brush");
      let reads=0,tracked;
      const orig=CanvasRenderingContext2D.prototype.getImageData;
      try{
        CanvasRenderingContext2D.prototype.getImageData=function(...args){
          if(this===tracked)reads++;
          return orig.apply(this,args);
        };
        for(let i=0;i<240;i++){
          ops.extendStroke(startX+153*Math.sin(.125*i),256+144*Math.sin(.107*i),{time:i*2});
          if(i%3===0){
            const ctx=PS.visualOf(active(),doc).canvas.getContext("2d");
            if(!ctx.getContextAttributes?.().willReadFrequently)throw Error("Not a software surface");
            tracked=ctx;
          }
        }
        ops.endStroke();
      }finally{CanvasRenderingContext2D.prototype.getImageData=orig;}
      return reads;
    };
    try{
      const blank=stroke(300,41,59,{red:17,green:184,blue:200});
      const before=await shot(active());
      const painted=stroke(520,67,100,{red:150,green:38,blue:70});
      const after=await shot(active());
      const replay=await shot(PS.newRaster("Replay",{...active(),id:PS.newId()}));
      ops.undo();const undo=await shot(active());
      ops.redo();const redo=await shot(active());
      return {blank,painted,before,after,undo,redo,replay};
    }finally{ops.closeDoc(doc);}
  });
  if(!report)return t.skip("No direct pixel restore");
  assert.deepEqual(report.undo,report.before);
  assert.deepEqual(report.redo,report.after);
  assert.deepEqual(report.replay,report.after);
  assert.notDeepEqual(report.after,report.before);
  assert.equal(report.blank,0);
  assert.ok(report.painted>0);
  assert.deepEqual(app.problems,[]);
});

test("A rotated hard tip keeps its faint outer edge across a preview and replay",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const samples=await app.evaluate(async()=>{
    await TypeRDesktop.rasterReady;
    const PS=TypeRPhotoshop,{ops}=PS,w=920,h=831;
    const doc=ops.newDocument({name:"Cap",width:w,height:h,resolution:72});
    try{
      const layer=PS.newRaster("Ink"),id=layer.id;
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[id]});
      const read=l=>{
        const v=PS.visualOf(l,doc),x=255-v.x,y=105-v.y;
        return v.canvas.getContext("2d").getImageData(x,y,1,1).data[3];
      };
      const op={color:{red:0,green:0,blue:0},size:16,opacity:1,hardness:100};
      if(!ops.beginStroke(id,op)||!doc.liveStroke.round)throw Error("No round brush");
      ops.extendStroke(264.002,105.5,{time:1});
      ops.extendStroke(785,321.5,{time:2});
      const preview=read(doc.state.layers.at(-1));
      ops.endStroke();
      const last=doc.state.layers.at(-1),after=read(last);
      const replay=read(PS.newRaster("Replay",{...last,id:PS.newId()}));
      ops.undo();ops.redo();
      return [preview,after,replay,read(doc.state.layers.at(-1))];
    }finally{ops.closeDoc(doc);}
  });
  assert.ok(samples[0]>=2&&samples[0]<=4,JSON.stringify(samples));
  assert.deepEqual(samples,Array(4).fill(samples[0]));
});
