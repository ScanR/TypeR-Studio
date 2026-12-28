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

test("Opacity previews reuse only unchanged, versioned patches above an immutable page",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const PS=TypeRPhotoshop,D=TypeRDesktop,w=497,h=417;
    await D.rasterReady;
    const picture=(colour,x=0,y=0,width=w,height=h)=>{
      const ctx=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      ctx.fillStyle=colour;ctx.fillRect(x,y,width,height);
      return ctx;
    };
    const lower=picture("#8e3959"),mid=picture("#ffd43887",32,30,138,112);
    const top=picture("#17cd447d",75,52,119,124);
    const rows=[{canvas:lower.canvas,x:0,y:0,alpha:1,blend:"source-over",static:true},
      {canvas:mid.canvas,x:0,y:0,alpha:.4,blend:"multiply",patch:{left:32,top:30,right:170,bottom:142},version:4},
      {canvas:top.canvas,x:0,y:0,alpha:.8,blend:"saturation",patch:{left:75,top:52,right:194,bottom:176},version:7}];
    const expected=picture("#111113"),actual=picture("#111113");
    let checks=0,components=0,reads=0;
    function compare(warm=false,keep=false,rect=null){
      const clip=rect||{left:0,top:0,right:w,bottom:h};
      const {left,top,right,bottom}=clip;
      if(!keep)expected.clearRect(left,top,right-left,bottom-top);
      for(const row of rows)if(!D.composeLayer(expected,row.canvas,row.x,row.y,row.blend,row.alpha,clip))throw Error("Reference");
      const proto=CanvasRenderingContext2D.prototype,read=proto.getImageData;
      let calls=0;
      proto.getImageData=function(...args){calls++;return read.apply(this,args);};
      let done;
      try{done=D.paintPatches(actual,rows,keep,rect);}finally{proto.getImageData=read;}
      if(!done||warm!==!calls)throw Error(["unexpected read",checks,calls,warm,done]);
      const a=actual.getImageData(0,0,w,h).data,b=expected.getImageData(0,0,w,h).data;
      const at=a.findIndex((v,i)=>v!==b[i]);
      if(at!==-1)throw Error(["changed",checks,at,a[at],b[at]]);
      checks++;components+=a.length;reads+=calls;
    }
    compare();
    for(const alpha of [.17,.63,1,.1]){rows[2].alpha=alpha;compare(true);}
    rows[1].alpha=.21;compare();
    rows[2].alpha=.49;compare(true);
    mid.fillStyle="#c80916";mid.fillRect(59,76,45,46);rows[1].version++;
    compare();
    top.fillStyle="#048ad1";top.fillRect(78,100,54,51);rows[2].version++;
    compare();
    rows[2].blend="color-burn";compare();
    rows[2].x+=8;rows[2].patch.left+=8;rows[2].patch.right+=8;compare();
    const clip={left:35,top:47,right:187,bottom:149};
    compare(false,false,clip);compare(true,false,clip);
    compare(false,true,clip);
    compare();
    delete rows[1].version;compare();
    mid.fillStyle="#9f0245";mid.fillRect(78,87,42,37);
    compare();
    rows[1].version=6;compare();
    rows[0].static=false;lower.fillStyle="#4a8f4b";lower.fillRect(60,40,89,99);
    compare();
    rows[0].static=true;compare();
    const alias=D.paintPatches(lower,rows,false);
    return {checks,components,reads,alias};
  });
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.alias,false);
  assert.equal(report.checks,20);
  assert.deepEqual(app.problems,[]);
});

test("Small clipped previews include their margins without repainting the full backdrop",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,w=389,h=271;
    await D.rasterReady;
    let seed=1058,components=0,calls=0;
    for(const software of [false,true])for(const opaque of [false,true]){
      const context=read=>PS.newCanvas(w,h).getContext("2d",{willReadFrequently:read});
      const lower=context(software),upper=context(!software),full=context(!software),actual=context(!software);
      const noise=(ctx,x,y,width,height,solid)=>{
        const image=ctx.createImageData(width,height),pixels=new Uint32Array(image.data.buffer);
        for(let i=0;i<pixels.length;i++){
          seed=Math.imul(seed,1664525)+1013904223>>>0;
          pixels[i]=solid?seed|0xff000000:seed;
        }
        ctx.putImageData(image,x,y);
      };
      noise(lower,0,0,w,h,opaque);
      noise(upper,120,56,149,91,false);
      const base={canvas:lower.canvas,x:0,y:0,alpha:1,blend:"source-over",static:false};
      const paint={canvas:upper.canvas,x:0,y:0,alpha:.31,blend:"multiply",version:1,
        patch:{left:120,top:56,right:269,bottom:147}};
      // Both paths start with the same pixels, including outside the clip.
      for(const ctx of [full,actual]){ctx.fillStyle="#7bc321";ctx.fillRect(0,0,w,h);}
      const draw=actual.drawImage.bind(actual);
      actual.drawImage=(...args)=>{calls++;return draw(...args);};
      const rect={left:109,top:49,right:279,bottom:153};
      const samples=[.1,.74,.5,1];
      const render=(ctx,cache)=>{
        base.static=cache;
        return samples.map(alpha=>{
          paint.alpha=alpha;
          if(!D.paintPatches(ctx,[base,paint],false,rect))throw Error("Missing preview");
          return ctx.getImageData(0,0,w,h).data;
        });
      };
      const a=render(full,false),b=render(actual,true);
      for(let i=0;i<a.length;i++){
        const at=a[i].findIndex((v,k)=>v!==b[i][k]);
        if(at!==-1)throw Error([software,opaque,i,at,a[i][at],b[i][at]]);
        components+=a[i].length;
      }
    }
    return {components,calls};
  });
  assert.equal(report.components,389*271*4*16);
  assert.equal(report.calls,0);
  assert.deepEqual(app.problems,[]);
});

test("Narrow patches match the portable compositor without touching adjacent rows",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const kernel=async scalar=>new WebAssembly.Instance(await WebAssembly.compile(
      await __typerTestCall("raster",{scalar})),{math:Math}).exports;
    const portable=await kernel(true);
    let fast;
    try{fast=await kernel(false);}catch(error){
      if(error instanceof WebAssembly.CompileError)return null;
      throw error;
    }
    let seed=873409,checked=0;
    const random=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    for(const width of [3,4,5,15,16,17,21,30,31,43,86,127,253,512,1023,1024,1025]){
      const height=7;
      for(const pad of [0,5]){
        const stride=width+pad,start=stride+(pad>>1),length=stride*(height+2);
        const src=Uint32Array.from({length:width*height},random);
        const dst=Uint32Array.from({length},random);
        for(let i=0;i<length;i++)if(i%7===0)dst[i]&=0xffffff;
        const apply=(api,mode,opacity,sw)=>{
          const from=api.plane(0,src.length),to=api.plane(1,dst.length);
          new Uint32Array(api.memory.buffer,from,src.length).set(src);
          new Uint32Array(api.memory.buffer,to,length).set(dst);
          if(!api.composite_patch(stride,start,width,mode,opacity,sw))throw Error("Patch rejected");
          return new Uint32Array(api.memory.buffer,to,length);
        };
        for(const sparse of [false,true]){
          if(sparse)for(let i=0;i<src.length;i++)if(i%4!==1)src[i]&=0xffffff;
          for(let mode=0;mode<18;mode++)for(const sw of [0,1])for(const opacity of [0,1,127,128,245,255]){
            const a=apply(portable,mode,opacity,sw),b=apply(fast,mode,opacity,sw);
            for(let i=0;i<length;i++){
              if(a[i]!==b[i])throw Error(["mismatch",i,width,pad,mode,opacity,sw,sparse,a[i],b[i]]);
              if((i<start||i>=start+height*stride||(i-start)%stride>=width)&&b[i]!==dst[i])
                throw Error(["outside patch",i,width,pad]);
            }
            checked+=length;
          }
        }
      }
    }
    return checked;
  },null,60000);
  if(report===null){t.skip("WebAssembly SIMD unavailable");return;}
  assert.ok(report>30_000_000);
  assert.deepEqual(app.problems,[]);
});

test("An interrupted patch leaves the backdrop ready for ordinary layer painting",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,w=317,h=245;
    await D.rasterReady;
    const context=()=>PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
    const area={left:35,top:25,right:280,bottom:209};
    const patch={left:74,top:61,right:145,bottom:120};
    const failures=[];
    let checked=0;
    for(const keep of [false,true])for(const partial of [false,true]){
      for(const fault of ["read","write",...(keep?[]:["transfer"])]){
        const source=context(),base=context(),target=context();
        source.fillStyle="rgba(251,27,42,.57)";source.fillRect(74,61,71,59);
        base.fillStyle="rgba(31,173,212,.61)";base.fillRect(0,0,w,h);
        target.fillStyle="rgba(232,27,190,.48)";target.fillRect(0,0,w,h);
        const first={canvas:base.canvas,blend:"source-over",alpha:1,static:true,x:0,y:0};
        const ink={canvas:source.canvas,blend:"multiply",alpha:.66,patch,version:2,x:0,y:0};
        const rect=partial?area:null;
        if(!keep){
          if(partial)target.clearRect(35,25,245,184);
          else target.clearRect(0,0,w,h);
        }
        target.globalAlpha=.37;target.globalCompositeOperation="xor";
        const before=target.getImageData(0,0,w,h).data;
        const fail=()=>{throw Error("Unavailable "+fault);};
        if(fault==="read")source.getImageData=fail;
        if(fault==="write")target.putImageData=fail;
        if(fault==="transfer")target.drawImage=fail;
        const id=[keep,partial,fault];
        try{
          if(D.paintStack(target,keep?[ink]:[first,ink],keep,rect))failures.push([...id,"accepted"]);
        }catch(e){failures.push([...id,e.message]);}
        if(target.globalAlpha!==.37||target.globalCompositeOperation!=="xor")failures.push([...id,"state"]);
        const after=target.getImageData(0,0,w,h).data;
        const diff=after.findIndex((v,i)=>v!==before[i]);
        if(diff!==-1)failures.push([...id,"changed",diff]);
        checked+=after.length;
      }
    }
    return {checked,failures};
  });
  assert.equal(report.checked,317*245*4*10);
  assert.deepEqual(report.failures,[]);
  assert.deepEqual(app.problems,[]);
});
