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
