"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {page,operators}=require("./layer-fixture.cjs");
const stack=async ({w,h,seed=221,software,large})=>{
  const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
  const make=(width,height,opaque=false)=>{
    const canvas=PS.newCanvas(width,height);
    const ctx=canvas.getContext("2d",{willReadFrequently:software});
    const p=ctx.createImageData(width,height);
    const v=new Uint32Array(p.data.buffer);
    for(let i=0;i<v.length;i++){
      seed=Math.imul(seed,1664525)+1013904223>>>0;
      v[i]=opaque?(seed|0xff000000):seed;
    }
    ctx.putImageData(p,0,0);
    return canvas;
  };
  const names=["normal","multiply","soft light","hue","color burn","saturation","color dodge","overlay","hard light","difference","lighten","exclusion",
    "color","screen","darken","luminosity","linear dodge"];
  const doc=ops.newDocument({name:"GPU.psd",width:w,height:h,resolution:72,background:"#ffffff"});
  const bases=[make(w,h,true),make(w,h),make(w-124,h-66)];
  const script=names.map((blend,i)=>({id:PS.newId(),bitmap:i===0?bases[0]:make(w-i*7,h-i*11),kind:"raster",opacity:i%2?1:.483,blend,dx:i%3*13-9,dy:i%2*4-12,visible:true,name:blend}));
  const ctx=make(w,h).getContext("2d");
  const target=make(w,h).getContext("2d");
  const swap=D.paintStack;
  if(!swap)throw Error("GPU support not built");
  const clip={left:21,top:18,right:w-25,bottom:h-34};
  let active=0,frames=0;
  let max=0,errors=0,changed=0,total=0,save;
  const bad=[];
  const fast=(...args)=>{const drawn=swap(...args);if(drawn)active++;return drawn;};
  for(let i=0;i<(large?38:20);i++){
    const first={...script[0],bitmap:bases[i%3],opacity:1,dx:0,dy:0};
    const s=script[i%(names.length-1)+1],a=i%2?s.opacity:1;
    const visible={...s,opacity:a};
    const items=[first,visible];
    if(i===18||i===15)items.push({...script[10],blend:"color dodge",id:PS.newId()});
    if(i===19)items.push({...script[13],blend:"color",visible:false,id:PS.newId()});
    ops.setLayers(items,"Pair",{activeIds:[s.id]});
    const rect=i%2?clip:i%3?null:{left:-31,top:-17,right:w-4,bottom:h+40};
    const keep=i%4>=2;
    const options={screen:true,rect,keep};
    for(const g of [ctx,target]){
      g.clearRect(0,0,w,h);
      g.fillStyle="#77889987";g.fillRect(0,0,w,h);
    }
    D.paintStack=null;
    const rect0=rect||{left:0,top:0,right:w,bottom:h};
    if(!keep)ctx.clearRect(rect0.left,rect0.top,rect0.right-rect0.left,rect0.bottom-rect0.top);
    const modes={"normal":"source-over","linear dodge":"lighter","hard light":"hard-light","soft light":"soft-light","color burn":"color-burn","color dodge":"color-dodge"};
    for (const layer of items)if(layer.visible)D.composeLayer(ctx,layer.bitmap,layer.dx,layer.dy,modes[layer.blend]||layer.blend,layer.opacity,rect0);
    const before=active;
    D.paintStack=fast;
    PS.paintDoc(doc,target,options);
    if(before===active&&i===0)await new Promise(r=>setTimeout(r,120));
    if(before===active)continue;frames++;
    const expected=ctx.getImageData(0,0,w,h).data;
    const actual=target.getImageData(0,0,w,h).data;
    let peak=0,mismatches=0;
    for(let j=0;j<actual.length;j++){
      const m=j|3;
      const d=j%4===3?Math.abs(actual[j]-expected[j]):Math.abs(Math.round(actual[j]*actual[m]/255)-Math.round(expected[j]*expected[m]/255));
      peak=Math.max(peak,d);if(d)mismatches++;if(d>1)errors++;
    }
    if(peak>1)bad.push([i,s.blend,peak,mismatches]);
    max=Math.max(max,peak);changed+=mismatches;total+=actual.length;
  }
  D.paintStack=swap;
  // Don't leave a pending screen repaint of this document in the next
  // test. A different page legitimately evicts the one retained frame.
  ops.closeDoc(doc);
  return {active,frames,max,errors,changed,total,bad};
};
test("Opacity, RGB components and layer stacks",async t=>{
  const tmp=workspace(),app=await launch(tmp);
  t.after(async()=>{try{await app.close();}finally{tmp.remove();}});
  const report=await app.evaluate(page,{modes:operators,w:161,h:217});
  if(process.platform!=="win32")assert.ok(report.calls>9,"page compositor was not used");
  for(const name of operators)await t.test(name,()=>{
    assert.equal(report.result[name].error,0,"partial redraw changed pixels");
  });
  const warm=process.platform!=="darwin"?"disabled":await app.evaluate(async()=>{
    if(!TypeRDesktop.paintStack)return "disabled";
    if(!document.createElement("canvas").getContext("webgl2"))return "no-webgl";
    const ctx=TypeRPhotoshop.newCanvas(619,537).getContext("2d");
    const src=TypeRPhotoshop.newCanvas(619,537);
    const input=[{canvas:src,x:0,y:0,alpha:1,blend:"multiply",static:true}];
    for(let i=0;i<200;i++){
      if(TypeRDesktop.paintStack(ctx,input,false,null))return "ready";
      await new Promise(r=>setTimeout(r,20));
    }
    return "failed";
  });
  if(process.platform==="darwin"&&warm!=="no-webgl")assert.equal(warm,"ready");
  if(warm==="no-webgl")t.diagnostic("No WebGL 2 on this runner. Using Rust software compositing.");
  if(warm==="ready")for(const software of [true,false])await t.test(software?"software backing store":"accelerated backing store",async()=>{
    const r=await app.evaluate(stack,{w:619,h:537,software,large:!!process.env.TYPER_LARGE_TESTS});
    t.diagnostic(JSON.stringify(r));
    assert.deepEqual(r.bad,[]);
    assert.ok(r.active>=(process.env.TYPER_LARGE_TESTS?32:16),"Accelerated compositing was not active");
  });
  if(warm==="ready")await t.test("original bitmaps and live strokes invalidate retained textures",async()=>{
    assert.equal(await app.evaluate(async ()=>{
    const PS=TypeRPhotoshop;
    const w=561,h=535;
    const make=colour=>{
      const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d");
      ctx.fillStyle=colour;ctx.fillRect(0,0,w,h);
      return canvas;
    };
    const lower=make("#a1c764"),upper=make("#66aaaa");
    const rows=[{canvas:lower,x:0,y:0,alpha:1,blend:"source-over",static:true},
      {canvas:upper,x:0,y:0,alpha:.5,blend:"multiply",static:true}];
    const expected=make("#000").getContext("2d"),target=make("#000").getContext("2d");
    let checks=0;
    async function compare(rect,keep=false){
      if(!keep)expected.clearRect(rect?.left??0,rect?.top??0,rect?rect.right-rect.left:w,rect?rect.bottom-rect.top:h);
      for(const row of rows)TypeRDesktop.composeLayer(expected,row.canvas,row.x,row.y,row.blend,row.alpha,rect);
      if(!TypeRDesktop.paintStack(target,rows,keep,rect))throw Error("GPU path skipped "+checks);
      const a=expected.getImageData(0,0,w,h).data,b=target.getImageData(0,0,w,h).data;
      for(let i=0;i<a.length;i++)if(a[i]!==b[i])throw Error("Stale pixel "+checks+" "+i+" "+a[i]+" "+b[i]);
      checks++;
    }
    const clip={left:0,top:84,right:246,bottom:336};
    await compare(null);
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const patches=TypeRDesktop.paintPatches;
    let readbacks=0;
    TypeRDesktop.paintPatches=(...args)=>{readbacks++;return patches(...args);};
    try{await compare(clip);}
    finally{TypeRDesktop.paintPatches=patches;}
    if(readbacks)throw Error("Read back a matching static stack");
    rows.push({canvas:make("#8c47d9"),x:0,y:0,alpha:.4,blend:"soft-light",static:true});
    await compare(null);
    rows[2].alpha=.71;await compare(null);
    rows[2].alpha=.25;await compare(clip);
    rows[2].x=-91;await compare(null);
    rows[1].x=-22;await compare(null);
    rows[0].canvas=make("#308f55");await compare(null);
    rows.pop();await compare(null);
    rows[1].alpha=.766;await compare(clip);
    await compare(null);
    rows[1].blend="difference";rows[1].x=-19;await compare(null);
    rows[1].canvas=make("#b7c347");await compare(null);
    rows[1].static=false;
    const active=rows[1].canvas.getContext("2d");
    for(const ink of ["#112233","#778844","#cc5500","#000000"]){
      active.fillStyle=ink;active.fillRect(20,100,124,145);
      await compare(clip);
    }
    // A formerly immutable bitmap used for a live preview can subsequently
    // become the committed static layer again. No cached texture, partial
    // redraw, prefix or final snapshot can survive that transition.
    rows[1].static=true;
    await compare(null);
    rows.push({canvas:make("#8c47d9"),x:0,y:0,alpha:.4,blend:"soft-light",static:true});
    await compare(null);
    rows[1].static=false;
    active.fillStyle="#f42";active.fillRect(54,130,68,31);
    await compare(clip);
    rows[1].static=true;
    await compare(null);
    rows.pop();
    rows[1].static=false;
    await compare(null,true);
    rows.reverse();await compare(null);
    return checks;
  }),23);
  });
  if(warm==="ready")await t.test("the edit preview can repaint the same canvas between renders",async()=>{
    assert.deepEqual(await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,w=588,h=566;
      const doc=ops.newDocument({name:"Preview.psd",width:w,height:h,resolution:72,background:"#ffffff"});
      const bitmap=PS.newCanvas(w,h),target=PS.newCanvas(w,h).getContext("2d");
      const source=bitmap.getContext("2d");
      const change={id:PS.newId(),name:"R",kind:"raster",opacity:1,visible:true,bitmap:PS.newCanvas(w,h),dx:0,dy:0,blend:"multiply"};
      ops.setLayers([doc.state.layers[0],change],"Add",{activeIds:[change.id]});
      doc.preview={...change,bitmap};
      const found=[];
      for(const colour of ["#112233","#fefefe","#695127"]){
        source.fillStyle=colour;source.fillRect(0,0,w,h);
        PS.paintDoc(doc,target);
        found.push([...target.getImageData(333,300,1,1).data]);
      }
      doc.preview=null;
      return found;
    }),[[17,34,51,255],[254,254,254,255],[105,81,39,255]]);
  });
  assert.deepEqual(app.problems,[]);
});
