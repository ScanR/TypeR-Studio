"use strict";
// A failed GPU pass must be replaced before the editor can use a pixel.
// A later correction could overwrite a second tool or miss a quick save.
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
for(const mode of ["stack","edges","cubic"])test("A GPU error cannot enter the document or its history: "+mode,
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async mode=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,w=1019,h=775;
    if(!document.createElement("canvas").getContext("webgl2"))return null;
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    await D.rasterReady;
    await wait(300);
    const picture=(colour)=>{
      const ctx=PS.newCanvas(w,h).getContext("2d");
      ctx.fillStyle=colour;ctx.fillRect(0,0,w,h);
      return ctx.canvas;
    };
    const source=picture("#fee346"),front=picture("#ff5555");
    const matrix=mode==="edges"?[.85,.13,-.13,.85,112,0]:[1.23,.25,-.25,1.23,200,0];
    const rows=[{canvas:source,x:0,y:0,alpha:1,blend:"source-over",static:true},
      {canvas:front,x:0,y:0,alpha:.6,blend:"multiply",static:true}];
    const output=PS.newCanvas(w,h),target=output.getContext("2d");
    let draws=0,broken=false;
    const proto=WebGL2RenderingContext.prototype,draw=proto.drawArrays;
    proto.drawArrays=function(...args){
      draws++;
      if(broken)return draw.call(this,this.TRIANGLES,0,-1);
      return draw.apply(this,args);
    };
    const render=()=>{
      if(mode==="stack"){
        if(D.paintStack(target,rows,false))return;
        target.clearRect(0,0,w,h);
        for(const row of rows)if(!D.composeLayer(target,row.canvas,0,0,row.blend,row.alpha))throw Error("No stack fallback");
      }else if(!D.transformPicture(source,output,0,0,0,0,w,h,matrix))throw Error("No transform fallback");
    };
    try{
      for(let i=0;i<20&&!draws;i++){render();await wait(30);}
      if(!draws)throw Error("The accelerated path was never reached");
      await wait(100);
      rows[1].alpha=.77;
      target.clearRect(0,0,w,h);
      broken=true;draws=0;
      render();
      const failures=draws;
      const snapshot=()=>target.getImageData(0,0,w,h).data;
      const first=snapshot();
      target.fillStyle="#0000ff";target.fillRect(375,298,23,19);
      const marked=snapshot();
      await wait(175);
      const settled=snapshot();
      target.clearRect(0,0,w,h);
      render();
      const fallback=snapshot();
      broken=false;
      draws=0;
      await wait(850);
      rows[1].alpha=.71;
      for(let i=0;i<30&&!draws;i++){render();if(!draws)await wait(25);}
      const recovered=draws;
      return {failures,recovered,changed:first.findIndex((v,i)=>v!==fallback[i]),
        late:marked.findIndex((v,i)=>v!==settled[i]),centre:Array.from(fallback.slice((390*w+507)*4,(390*w+507)*4+4))};
    }finally{proto.drawArrays=draw;}
  },mode);
  if(!report){t.skip("WebGL 2 unavailable");return;}
  assert.ok(report.failures>0);
  assert.ok(report.recovered>0,"acceleration never recovered");
  assert.equal(report.centre[3],255);
  assert.equal(report.changed,-1,JSON.stringify(report));
  assert.equal(report.late,-1,JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});

// WebGL may accept a canvas size but give it a smaller backing store.
// Both the in-progress paint and the next replay need the whole page.
for(const axis of ["width","height"])test("A cropped WebGL buffer is never displayed or cached: "+axis,
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async axis=>{
    const PS=TypeRPhotoshop,D=TypeRDesktop,w=873,h=657;
    if(!document.createElement("canvas").getContext("webgl2"))return null;
    await D.rasterReady;
    const picture=(width,colour)=>{
      const ctx=PS.newCanvas(width,h).getContext("2d");
      ctx.fillStyle=colour;ctx.fillRect(0,0,width,h);
      return ctx.canvas;
    };
    const pair=width=>[{canvas:picture(width,"#fda843"),blend:"source-over",alpha:1},
      {canvas:picture(width,"#bf60c5"),blend:"multiply",alpha:.7}]
      .map(row=>({...row,static:true,x:0,y:0}));
    const target=picture(w,"#ff0000").getContext("2d"),rows=pair(w);
    const other=picture(w-1,"#112233").getContext("2d"),smaller=pair(w-1);
    D.prepareStack(w,h);
    const warm=async()=>{
      for(let i=0;i<80;i++){
        if(D.paintStack(other,smaller,false))return true;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      return false;
    };
    if(!await warm())throw Error("GPU path skipped");
    const proto=HTMLCanvasElement.prototype,descriptor=Object.getOwnPropertyDescriptor(proto,axis);
    const size=axis==="width"?w:h;
    let hits=0;
    Object.defineProperty(proto,axis,{...descriptor,set(value){
      if(value===size){
        hits++;
        value>>=1;
      }
      descriptor.set.call(this,value);
    }});
    let used;
    try{used=D.paintStack(target,rows,false);}finally{Object.defineProperty(proto,axis,descriptor);}
    const last=()=>[...target.getImageData(w-1,h-1,1,1).data];
    const before=last();
    for(const row of rows)if(!D.composeLayer(target,row.canvas,0,0,row.blend,row.alpha))throw Error("No fallback");
    const after=last();
    D.paintStack(target,rows,false);
    return {hits,used,before,after,replay:last(),smaller:await warm()};
  },axis);
  if(!report){t.skip("WebGL 2 unavailable");return;}
  assert.ok(report.hits>0);
  assert.equal(report.used,false);
  assert.deepEqual(report.before,[255,0,0,255]);
  assert.deepEqual(report.after,[208,94,56,255]);
  assert.deepEqual(report.replay,report.after);
  assert.ok(report.smaller,"A different page lost acceleration");
  assert.deepEqual(app.problems,[]);
});

// A rejected draw must not destroy the lower layers needed by fallback.
for(const partial of [false,true])test("A failed transfer preserves the canvas beneath a "+(partial?"partial":"full")+" proof",
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const result=await app.evaluate(async partial=>{
    if(!document.createElement("canvas").getContext("webgl2"))return null;
    const PS=TypeRPhotoshop,D=TypeRDesktop,w=871,h=733;
    await D.rasterReady;
    const make=colour=>{
      const ctx=PS.newCanvas(w,h).getContext("2d");
      ctx.fillStyle=colour;ctx.fillRect(0,0,w,h);
      return ctx;
    };
    const ctx=make("#3456ff87"),source=make("#28afa752").canvas;
    const rows=[{canvas:source,x:0,y:0,alpha:.4,blend:"multiply",static:true}];
    const rect=partial?{left:31,top:15,right:w-44,bottom:h-3}:null;
    D.prepareStack(w,h);
    let warm=false;
    for(let i=0;i<80&&!warm;i++){
      warm=D.paintStack(ctx,rows,true,rect);
      if(!warm)await new Promise(r=>setTimeout(r,25));
    }
    if(!warm)throw Error("GPU path skipped");
    const snap=()=>ctx.getImageData(0,0,w,h).data;
    const before=snap();
    let attempts=0,used;
    ctx.drawImage=()=>{attempts++;throw Error("Rejected transfer");};
    try{used=D.paintStack(ctx,rows,true,rect);}finally{delete ctx.drawImage;}
    return {attempts,used,first:snap().findIndex((v,i)=>v!==before[i])};
  },partial);
  if(!result){t.skip("WebGL 2 unavailable");return;}
  assert.deepEqual(result,{attempts:1,used:false,first:-1});
  assert.deepEqual(app.problems,[]);
});
