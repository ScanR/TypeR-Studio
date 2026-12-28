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
      return {failures,changed:first.findIndex((v,i)=>v!==fallback[i]),
        late:marked.findIndex((v,i)=>v!==settled[i]),centre:Array.from(fallback.slice((390*w+507)*4,(390*w+507)*4+4))};
    }finally{proto.drawArrays=draw;}
  },mode);
  if(!report){t.skip("WebGL 2 unavailable");return;}
  assert.ok(report.failures>0);
  assert.equal(report.centre[3],255);
  assert.equal(report.changed,-1,JSON.stringify(report));
  assert.equal(report.late,-1,JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});
