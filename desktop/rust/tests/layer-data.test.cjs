"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const imported=require("../benchmarks/import-layers.cjs");

async function layers(){
  const D=TypeRDesktop,PS=TypeRPhotoshop,w=557,h=523;
  if(!document.createElement("canvas").getContext("webgl2"))return null;
  let seed=997,uploads=0,stages=0,passes=0,changed=0,worst=0,total=0;
  const picture=(width,height)=>{
    const canvas=PS.newCanvas(width,height);
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    const imageData=new ImageData(width,height);
    const pixels=new Uint32Array(imageData.data.buffer);
    for(let i=0;i<pixels.length;i++)pixels[i]=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    ctx.putImageData(imageData,0,0);
    return {imageData,canvas};
  };
  const expected=picture(w,h).canvas.getContext("2d"),target=picture(w,h).canvas.getContext("2d");
  D.prepareStack(w,h);
  const fallback=picture(w,h);
  const first=[{canvas:fallback.canvas,x:0,y:0,alpha:1,blend:"multiply",static:true}];
  let ready=false;
  for(let i=0;i<200;i++){
    if(D.paintStack(target,first,false,null)){ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  if(!ready)throw Error("No stack after shader compilation");
  const proto=WebGL2RenderingContext.prototype,tex=proto.texSubImage2D;
  proto.texSubImage2D=function(...args){
    if(args.at(-1) instanceof Uint8Array)uploads++;
    return tex.apply(this,args);
  };
  const check=rows=>{
    expected.clearRect(0,0,w,h);
    for(const {canvas,x,y,blend,alpha}of rows){
      if(!D.composeLayer(expected,canvas,x,y,blend,alpha,null))throw Error("Missing CPU compositor");
    }
    if(!D.paintStack(target,rows,false,null))throw Error("Missing GPU compositor");
    const a=expected.getImageData(0,0,w,h).data,b=target.getImageData(0,0,w,h).data;
    for(let i=0;i<a.length;i++){
      const m=i|3;
      const diff=i===m?Math.abs(a[i]-b[i]):Math.abs(Math.round(a[i]*a[m]/255)-Math.round(b[i]*b[m]/255));
      if(diff)changed++;
      if(diff>1)throw Error("Pixel "+i+" mismatch after "+passes+" frames, delta "+diff);
      worst=Math.max(worst,diff);
    }
    total+=a.length;passes++;
  };
  try{
    const child=[picture(w,h),picture(w,h)];
    if(D.layerUploads({width:w,height:h,children:child}))throw Error("Prepared a plain PSD");
    if(D.layerUploads({width:w,height:h,children:[child[0],{...child[1],text:{},opacity:.55}]}))
      throw Error("Prepared a text-only overlay");
    for(let mask=0;mask<8;mask++){
      const children=[picture(w,h),picture(w-17,h-33),picture(w-9,h-7)];
      children[1].opacity=.33;
      const stage=D.layerUploads({width:w,height:h,children});
      for(let j=0;j<children.length;j++)if(mask&(1<<j)){
        stage(children[j]);stages++;
      }
      const rows=children.map(({canvas},j)=>({
        canvas,static:true,x:[0,54,-7][j],y:[0,-22,5][j],alpha:[1,.33,.788][j],
        blend:["source-over","multiply","saturation"][j]
      }));
      check(rows);
      rows[2].alpha=.13;
      check(rows);
      rows.reverse();
      check(rows);
      // A damaged texture must not be reconstructed from the old import.
      rows[2].static=false;
      const ctx=rows[2].canvas.getContext("2d");
      ctx.fillStyle="#812209";ctx.fillRect(22,17,187,94);
      check(rows);
      rows[2].static=true;
      check(rows);
    }
    // Difficult half steps can occur only a few times in a full page.
    // They must survive a full repaint and its opacity preview exactly.
    for(const opaque of [false,true]){
      const background=picture(w,h),foreground=picture(w,h);
      if(opaque){
        const {imageData,canvas}=background;
        for(let i=3;i<imageData.data.length;i+=4)imageData.data[i]=255;
        canvas.getContext("2d").putImageData(imageData,0,0);
      }
      const base={canvas:background.canvas,x:0,y:0,alpha:1,blend:"source-over",static:true};
      const before=changed;
      for(const blend of ["soft-light","color-burn","color-dodge"]){
        for(const k of [255,178,204,45])check([base,{...base,canvas:foreground.canvas,blend,alpha:k/255}]);
        if(changed!==before)throw Error(blend+" changed "+(changed-before)+" components, opaque="+opaque);
      }
    }
    // Alpha rounds to 255. This layer is still the complete output.
    check([{...first[0],alpha:.99999,blend:"source-over"}]);
    return {uploads,stages,passes,worst,changed,total};
  }finally{proto.texSubImage2D=tex;}
}
test("Straight PSD bytes and premultiplied canvases share a stack without changing the order, clips or alpha",
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(layers);
  if(!report){t.skip("WebGL 2 unavailable");return;}
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.passes,65);
  assert.equal(report.stages,12);
  assert.ok(report.uploads>=report.stages);
  assert.ok(report.worst<=1);
  assert.deepEqual(app.problems,[]);
});
test("A six-layer PSD can be reopened and partially repainted without moving any edge",
  {skip:!process.env.TYPER_LARGE_TESTS||process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const result=await app.evaluate(imported,null,60000);
  t.diagnostic(JSON.stringify(result));
  for(const entry of [result.first,result.second]){
    assert.ok(Math.abs(entry.ink-762051998)<1000);
    assert.ok(entry.max<=1);
  }
  assert.deepEqual(app.problems,[]);
});

test("A two-layer proof draws to the final surface and can grow into a stack",
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,w=803,h=619;
    if(!document.createElement("canvas").getContext("webgl2"))return null;
    const source=(i)=>{
      const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d");
      ctx.fillStyle=["#16336681","#efac2082","#0e3873e8"][i];
      ctx.fillRect(i*127,i*93,w-i*127-53,h-i*93-11);
      return {canvas,x:0,y:0,alpha:i===0?1:.56,blend:i===2?"multiply":"source-over",static:true};
    };
    const rows=[source(0),source(1)],target=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
    const proto=WebGL2RenderingContext.prototype,original=proto.createFramebuffer;
    let frames=0;
    proto.createFramebuffer=function(...args){frames++;return original.apply(this,args);};
    try{
      D.prepareStack(w,h);
      target.fillStyle="red";
      target.fillRect(0,0,w,h);
      let ready=false;
      for(let i=0;i<100&&!ready;i++){
        ready=D.paintStack(target,rows,false,null);
        if(!ready)await new Promise(r=>setTimeout(r,25));
      }
      if(!ready)throw Error("GPU unavailable");
      const read=()=>target.getImageData(0,0,w,h).data;
      const before=read(),simple=frames;
      if(before[3]!==129||before[before.length-1]!==0)throw Error("Old page visible");
      rows.push(source(2));
      if(!D.paintStack(target,rows,false,null))throw Error("Stack unavailable");
      const changed=read().some((v,i)=>v!==before[i]);
      const third=frames;
      rows.push(source(1));
      if(!D.paintStack(target,rows,false,null))throw Error("Fourth layer unavailable");
      rows.length=2;
      if(!D.paintStack(target,rows,false,null))throw Error("Repaint failed");
      return {simple,third,frames,changed,restored:read().every((v,i)=>v===before[i])};
    }finally{proto.createFramebuffer=original;}
  });
  if(!report)return t.skip("No WebGL 2");
  assert.deepEqual(report,{simple:0,third:1,frames:2,changed:true,restored:true});
  assert.deepEqual(app.problems,[]);
});

test("All 18 blend modes match the portable compositor on every alpha pair",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const module=async scalar=>new WebAssembly.Instance(await WebAssembly.compile(
      await __typerTestCall("raster",{scalar})),{math:Math}).exports;
    const plain=await module(true);
    let fast;
    try{fast=await module(false);}catch(error){
      if(error instanceof WebAssembly.CompileError)return null;
      throw error;
    }
    const n=65536+3;
    const foreground=new Uint32Array(n),background=new Uint32Array(n);
    let seed=9034,checked=0;
    for(let i=0;i<n;i++){
      seed=Math.imul(seed,1664525)+1013904223>>>0;
      foreground[i]=seed&0x00ffffff|i<<24;
      seed=Math.imul(seed,1664525)+1013904223>>>0;
      background[i]=seed&0x00ffffff|(i>>8)<<24;
    }
    const calculate=(api,mode,opacity,sw)=>{
      const source=api.plane(0,n),target=api.plane(1,n);
      new Uint32Array(api.memory.buffer,source,n).set(foreground);
      new Uint32Array(api.memory.buffer,target,n).set(background);
      api.composite_rgba(mode,opacity,+sw);
      return new Uint32Array(api.memory.buffer,target,n);
    };
    for(let mode=0;mode<18;mode++)for(const sw of [false,true])for(const opacity of [1,2,63,127,128,203,254,255]){
      const a=calculate(plain,mode,opacity,sw),b=calculate(fast,mode,opacity,sw);
      for(let i=0;i<n;i++)if(a[i]!==b[i])throw Error([mode,sw,opacity,i,a[i],b[i]].join("/"));
      checked+=n;
    }
    // Single painted lanes, blank runs, pure greys and high chroma at
    // different alignments. Include pixels past the last full vector.
    for(let i=0;i<n;i++){
      const lane=i%4,group=i>>2,slot=(group>>1)%4;
      foreground[i]=group%2&&lane===slot?[0xff222222,0x71ff00ff,0xff00ff00,0x010000ff][slot]:0xffffff;
      background[i]=[0xff040404,0xff0000ff,0xdf3344ee,0x00ffffff,0x0100ffff][i%5];
    }
    for(let mode=0;mode<18;mode++){
      const a=calculate(plain,mode,137,false),b=calculate(fast,mode,137,false);
      for(let i=0;i<n;i++)if(a[i]!==b[i])throw Error(["sparse",mode,i,a[i],b[i]].join("/"));
      checked+=n;
    }
    // Every byte at every alpha on a transparent lower layer visits
    // every associated colour 0..alpha, including exact half-tones.
    for(let i=0;i<n;i++){
      const v=i&255,a=(i>>>8)&255;
      foreground[i]=(a<<24)|(v<<16)|((255-v)<<8)|v;
      background[i]=0x00bda531;
    }
    const checkTies=(mode,k)=>{
      const a=calculate(plain,mode,k,false),b=calculate(fast,mode,k,false);
      for(let i=0;i<n;i++)if(a[i]!==b[i])throw Error(["round",mode,k,i,a[i],b[i]].join("/"));
      checked+=n;
    };
    checkTies(0,255);
    // Burn and dodge use all 255 possible divisors and the special
    // solid-colour branch. Large products cross both 2^24 and 2^31.
    for(let i=0;i<n;i++){
      foreground[i]=0xff000000|(i&255)*65793;
      background[i]=0xff000000|((i>>>8)&255)*65793;
    }
    for(const mode of [11,12])for(const k of [1,128,203,254,255])checkTies(mode,k);
    return checked;
  },null,60000);
  if(report===null){t.skip("WebAssembly SIMD unavailable");return;}
  assert.equal(report,(65536+3)*(18*17+11));
  assert.deepEqual(app.problems,[]);
});

test("An immutable Linux proof reuses its prefix and drops it before any in-place brush edit",
  {skip:process.platform!=="linux"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,w=619,h=469;
    await D.rasterReady;
    let seed=381,checked=0,largest=0;
    const image=(sw=true)=>{
      const canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d",{willReadFrequently:sw});
      const data=ctx.createImageData(w,h);
      const words=new Uint32Array(data.data.buffer);
      for(let i=0;i<words.length;i++)words[i]=seed=Math.imul(seed,1664525)+1013904223>>>0;
      ctx.putImageData(data,0,0);
      return canvas;
    };
    const source=(blend,alpha=1,sw=true)=>({canvas:image(sw),blend,alpha,x:0,y:0,static:true});
    const rows=[source("source-over"),source("multiply",.68,false),source("soft-light",.75),source("color",.59)];
    const ctx=image().getContext("2d");
    let reads=0;
    for(const {canvas} of rows){
      const c=canvas.getContext("2d"),read=c.getImageData.bind(c);
      c.getImageData=(...args)=>{reads++;return read(...args);};
    }
    const compare=(name,area)=>{
      const base=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      const reference=base.getImageData(0,0,w,h);
      base.drawImage(rows[0].canvas,0,0);
      for(const row of rows.slice(1)){
        if(!D.composeLayer(base,row.canvas,0,0,row.blend,row.alpha))throw Error("Reference");
      }
      const expected=base.getImageData(0,0,w,h).data;
      reads=0;
      if(area){
        ctx.putImageData(reference,0,0);
      }
      // Only a band should cross the JavaScript heap on an opacity
      // change. A copy of the page here used to precede every pass.
      let handled;
      const write=Uint8ClampedArray.prototype.set;
      Uint8ClampedArray.prototype.set=function(data,...args){
        if(name==="last")largest=Math.max(largest,data.length);
        return write.call(this,data,...args);
      };
      try{handled=D.paintStack(ctx,rows,false,area);}finally{Uint8ClampedArray.prototype.set=write;}
      if(!handled)throw Error("Missing proof "+name);
      const actual=ctx.getImageData(0,0,w,h).data;
      for(let i=0;i<actual.length;i++){
        const x=(i>>2)%w,y=Math.floor(i/4/w);
        const inside=!area||x>=area.left&&x<area.right&&y>=area.top&&y<area.bottom;
        if(actual[i]!== (inside?expected[i]:0))throw Error([name,i,actual[i],expected[i]].join("/"));
      }
      checked+=actual.length;
      base.canvas.width=0;
      return reads;
    };
    const cold=compare("cold"),warm=compare("warm");
    const area={left:35,right:462,top:117,bottom:378};
    const partial=compare("partial",area);
    rows.at(-1).alpha=.878;
    const last=compare("last");
    rows[1].alpha=.522;
    const earlier=compare("earlier");
    rows[2].canvas.getContext("2d").clearRect(0,5,333,220);
    rows[2].static=false;
    D.paintStack(ctx,rows,false,area);
    rows[2].static=true;
    const changed=compare("changed");
    rows.reverse();
    const wrongBase=D.paintStack(ctx,rows,false);
    return {checked,cold,warm,partial,last,earlier,changed,wrongBase,largest};
  });
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.checked,619*469*4*6);
  assert.ok(report.cold>0&&report.earlier>0&&report.changed>0);
  assert.deepEqual([report.warm,report.partial,report.last],[0,0,0]);
  assert.equal(report.wrongBase,false);
  assert.ok(report.largest>0&&report.largest<=65536*4);
  assert.deepEqual(app.problems,[]);
});

test("A Linux PSD can lend each unmasked decoder allocation to the first full paint only",
  {skip:process.platform!=="linux"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,w=610,h=455,n=w*h;
    await D.rasterReady;
    let seed=9034,reads=0,checked=0;
    const surface=()=>PS.newCanvas(w,h).getContext("2d");
    function setup(){
      const children=["normal","multiply","color dodge","saturation"].map((blendMode,i)=>{
        const ctx=surface(),image=ctx.createImageData(w,h);
        const words=new Uint32Array(image.data.buffer);
        for(let k=0;k<n;k++)words[k]=seed=Math.imul(seed,1664525)+1013904223>>>0;
        ctx.putImageData(image,0,0);
        const get=ctx.getImageData.bind(ctx);
        ctx.getImageData=(...args)=>{reads++;return get(...args);};
        return {canvas:ctx.canvas,blendMode,opacity:i===0?1:.59,imageData:{typerDecoded:true,width:w,height:h,data:image.data}};
      });
      const rows=children.map(({canvas,opacity:alpha},i)=>({canvas,alpha,blend:["source-over","multiply","color-dodge","saturation"][i],
        x:0,y:0,static:true}));
      return {page:{children,width:w,height:h},rows};
    }
    const stage=page=>{
      const accept=D.layerUploads(page);
      if(!accept||!page.children.every(node=>accept(node)))throw Error("Decoder buffers not accepted");
    };
    const draw=rows=>{
      const target=surface();
      reads=0;
      if(!D.paintStack(target,rows,false))throw Error("First frame missing");
      const data=target.getImageData(0,0,w,h).data;
      target.canvas.width=0;
      return {data,count:reads};
    };
    const same=(ref,out)=>{
      for(let i=0;i<ref.length;i++)if(ref[i]!==out[i])throw Error("Pixel "+i+" / "+ref[i]+" / "+out[i]);
      checked+=ref.length;
    };
    const result=[];
    for(const mode of ["fresh","alias","detached","mutable","older"]){
      const {page,rows}=setup();
      stage(page);
      if(mode==="alias")rows.splice(2,0,{...rows[0],alpha:.28});
      if(mode==="detached")structuredClone(null,{transfer:[page.children[2].imageData.data.buffer]});
      if(mode==="mutable"){
        D.paintStack(surface(),rows.map(row=>({...row,static:false})),false);
        const ctx=rows[1].canvas.getContext("2d");
        ctx.fillStyle="#2040ac";
        ctx.fillRect(0,0,63,88);
      }
      if(mode==="older")D.layerUploads({width:w,height:h});
      const real=draw(rows);
      result.push(real.count);
      // Discard the cached output. The reference must read all sources.
      D.paintStack(surface(),[{...rows[0],static:false}],false);
      const ref=draw(rows);
      if(ref.count!==rows.length)throw Error(mode+" reused the cached page");
      same(ref.data,real.data);
    }
    const {page}=setup();
    const [a,b]=page.children;
    for(const invalid of [{mask:{}},{realMask:{}},{imageData:a.imageData},{imageData:{...b.imageData,typerDecoded:false}}]){
      if(D.layerUploads({...page,children:[a,{...b,...invalid}]}))throw Error("Unsafe packet retained");
    }
    return {checked,result};
  },null,30000);
  assert.deepEqual(report,{checked:610*455*4*5,result:[0,1,1,4,4]});
  assert.deepEqual(app.problems,[]);
});
