"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("The Linux software display keeps reductions and brush patches on the CPU",{skip:process.platform!=="linux"},async t=>{
  const work=workspace(),page=await launch({...work,env:{LIBGL_ALWAYS_SOFTWARE:"1"}});
  t.after(async()=>{try{await page.close();}finally{work.remove();}});
  const report=await page.evaluate(async()=>{
    const w=2400,h=3500,PS=TypeRPhotoshop,{ops}=PS;
    const frame=()=>new Promise(requestAnimationFrame);
    const screen=document.getElementById("canvas");
    const Canvas=HTMLCanvasElement.prototype,ctx=CanvasRenderingContext2D.prototype;
    const get=Canvas.getContext,draw=ctx.drawImage,paint=PS.paintDoc;
    const read=new WeakSet(),surfaces=new WeakSet(),failures=[];
    const software=c=>read.has(c)||get.call(c,"2d").getContextAttributes?.().willReadFrequently;
    let reductions=0,patches=0,watch=false,doc;
    let defaults=0;
    Canvas.getContext=function(kind,options){
      if(kind==="2d"&&options?.willReadFrequently)read.add(this);
      return get.apply(this,arguments);
    };
    PS.paintDoc=function(d,c,options){
      if(options?.screen)surfaces.add(c.canvas);
      return paint.apply(this,arguments);
    };
    ctx.drawImage=function(src){
      if(src instanceof HTMLCanvasElement&&(surfaces.has(src)||this.canvas===screen)){
        if(!software(src)||!software(this.canvas))failures.push([src.width,src.height,this.canvas.width,this.canvas.height]);
        if(surfaces.has(src)&&this.canvas.width===w/2&&this.canvas.height===h/2){
          reductions++;
          surfaces.add(this.canvas);
        }
        if(surfaces.has(src)&&src.width===600&&src.height===300&&this.canvas.width===300&&this.canvas.height===150)defaults++;
        if(watch&&this.canvas===screen&&src.width*src.height<w*h/4)patches++;
      }
      return draw.apply(this,arguments);
    };
    try{
      // A canvas already has the right size for this first reduction.
      doc=ops.newDocument({name:"Default size",width:600,height:300,resolution:72,background:"#ffffff"});
      TypeRApp.zoomTo(.25);
      await frame();await frame();
      ops.closeDoc(doc);
      doc=ops.newDocument({name:"Retouch",width:w,height:h,resolution:72,background:"#ffffff"});
      const layer=PS.newRaster("Ink");
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
      TypeRApp.zoomTo(.25);
      await frame();await frame();
      watch=true;
      for(let i=0;i<8;i++){
        ops.beginStroke(layer.id,{color:{red:83,green:25,blue:173},size:43,opacity:.8,hardness:100});
        ops.extendStroke(w/2-70+i,h/2);ops.extendStroke(w/2+i,h/2+21);ops.endStroke();
        await frame();
      }
      await frame();
      if(doc.state.layers.at(-1).paint.length!==8)throw Error("Lost paint");
      return {reductions,defaults,patches,failures,enabled:!!TypeRDesktop.softwareDisplay};
    }finally{
      Canvas.getContext=get;ctx.drawImage=draw;PS.paintDoc=paint;
      if(doc)ops.closeDoc(doc);
    }
  });
  t.diagnostic(JSON.stringify(report));
  assert.ok(report.patches>=6,"Expected bounded updates during live painting");
  assert.ok(report.reductions>=4,"Expected the first screentone reduction");
  assert.ok(report.defaults>=1,"Expected a reduction to 300 by 150");
  assert.deepEqual(report.failures,[]);
  assert.equal(report.enabled,true);
  assert.deepEqual(page.problems,[]);
});
