"use strict";
// Bands computed by the crew, against the single-threaded kernel.
const {launch,workspace}=require("./driver.cjs");
const test=require("node:test"),assert=require("node:assert/strict");
async function open(t,env){
  const work=workspace(),app=await launch({...work,env});
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    await TypeRDesktop.rasterReady;
    TypeRPhotoshop.ops.newDocument({name:"Page",width:300,height:300,resolution:72,background:"#ffffff"});
    // Same canvases as the editor, except that reads and writes are counted.
    window.crewFixture=async(cases,{alpha,break:stop=-1}={})=>{
      const api=new WebAssembly.Instance(await WebAssembly.compile(await __typerTestCall("raster",{})),{math:Math}).exports;
      let seed=5113;
      const out=[];
      for(const {w,h,to,matrix,fill,box=[0,0,w,h]}of cases){
        const canvas=document.createElement("canvas");
        canvas.width=w;canvas.height=h;
        const ctx=canvas.getContext("2d",{willReadFrequently:true}),image=ctx.createImageData(w,h);
        const words=new Uint32Array(image.data.buffer);
        for(let i=0;i<words.length;i++){
          seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          words[i]=alpha&&i%5<3?seed:seed|0xff000000;
        }
        ctx.putImageData(image,0,0);
        const [W,H,dx=0,dy=0]=to,n=w*h,src=api.plane(0,n),dst=api.plane(1,W*H);
        new Uint8Array(api.memory.buffer,src,4*n).set(ctx.getImageData(0,0,w,h).data);
        const background=fill==="#fff"?2:fill==="#000"?1:0;
        const [x,y,bw,bh]=box;
        if(!(matrix?api.transform_pixels(w,h,W,H,x,y,bw,bh,...matrix,background):
          api.scale_pixels(w,h,W,H,dx,dy,W-dx,H-dy)))throw Error("Reference refused");
        const exact=new Uint8Array(api.memory.buffer,dst,4*W*H).slice();
        let reads=0,writes=0,order=[],result=new Uint8ClampedArray(4*W*H);
        // Not a real canvas, so that nothing is drawn by the web view.
        const source={width:w,height:h,getContext:()=>({getContextAttributes:()=>({willReadFrequently:true}),
          getImageData:(...area)=>{if(reads++===stop)throw Error("interrupted");return ctx.getImageData(...area);}})};
        const target={width:W,height:H,getContext:()=>({drawImage(){throw Error("Native drawing");},
          clearRect:(a,b,c,d)=>{result.fill(0,4*W*b,4*W*(b+d));},
          putImageData:(part,left,top)=>{writes++;order.push(top);result.set(part.data,4*W*top);}})};
        const start=performance.now();
        const m=matrix&&[...matrix.slice(0,4),matrix[4]-matrix[0]*x-matrix[2]*y,matrix[5]-matrix[1]*x-matrix[3]*y];
        const done=matrix?TypeRDesktop.transformPicture(source,target,x,y,0,0,bw,bh,m,fill):
          TypeRDesktop.scalePicture(source,target,dx,dy,W-dx,H-dy);
        let different=0;
        for(let i=0;i<exact.length;i++)if(exact[i]!==result[i])different++;
        out.push({done,different,reads,writes,ms:performance.now()-start,shuffled:order.some((v,i)=>i&&v<order[i-1])});
      }
      return out;
    };
  });
  // The threads start with the first page.
  await new Promise(resolve=>setTimeout(resolve,700));
  return app;
}
const sizes=[
  {w:1750,h:1240,to:[875,620]},{w:1133,h:1907,to:[909,1103]},{w:583,h:1067,to:[1329,1881]},
  {w:1133,h:1907,to:[909,1103,.8,.125]},{w:2000,h:9000,to:[1000,4500]}
];
const turns=[[.182,.9,.9],[1.2,.6,.6],[-.7,1.4,1.2],[2.5,.8,.31],[1.5707963,1.3,1]].flatMap(([angle,sx,sy])=>
  [undefined,"#fff","#000"].map((fill,i)=>{
    const w=940,h=1310,c=Math.cos(angle),s=Math.sin(angle);
    const box=i===1?[31,44,800,1101]:[0,0,w,h],m=[c*sx,s*sx,-s*sy,c*sy];
    const xs=[0,box[2]*m[0],box[3]*m[2],box[2]*m[0]+box[3]*m[2]],ys=[0,box[2]*m[1],box[3]*m[3],box[2]*m[1]+box[3]*m[3]];
    const left=Math.floor(Math.min(...xs)),top=Math.floor(Math.min(...ys));
    return {w,h,box,fill,to:[Math.ceil(Math.max(...xs))-left,Math.ceil(Math.max(...ys))-top],matrix:[...m,-left+.3,-top+.7]};
  }));
test("Every band of the crew matches the kernel on one thread",{skip:process.platform==="win32"},async t=>{
  const app=await open(t);
  for(const alpha of [false,true]){
    const report=await app.evaluate(({cases,alpha})=>crewFixture(cases,{alpha}),{cases:[...sizes,...turns],alpha},60000);
    for(const [i,row]of report.entries()){
      assert.equal(row.done,true,"case "+i);
      assert.equal(row.different,0,"case "+i+" "+JSON.stringify(row));
    }
    t.diagnostic(JSON.stringify({alpha,shuffled:report.filter(r=>r.shuffled).length,ms:report.map(r=>Math.round(r.ms))}));
  }
  assert.deepEqual(app.problems,[]);
});
test("An interrupted read falls back to a complete picture",{skip:process.platform==="win32"},async t=>{
  const app=await open(t);
  for(const at of [0,2,3]){
    const [row]=await app.evaluate(({cases,at})=>crewFixture(cases,{break:at}),{cases:[sizes[1]],at},30000);
    assert.deepEqual([at,row.done,row.different],[at,true,0]);
    // The interrupted crew is gone. The next command found none and asked
    // for another one, which is ready shortly after.
    await app.evaluate(cases=>crewFixture(cases),[sizes[2]],30000);
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  const [row]=await app.evaluate(cases=>crewFixture(cases),[sizes[2]],30000);
  assert.deepEqual([row.done,row.different],[true,0]);
  assert.deepEqual(app.problems,[]);
});
test("The editor stays exact without shared memory",async t=>{
  const app=await open(t,{TYPER_ONE_THREAD:"1"});
  const report=await app.evaluate(cases=>crewFixture(cases),[sizes[0],sizes[2],turns[0]],30000);
  for(const row of report)assert.deepEqual([row.done,row.different,row.shuffled],[true,0,false]);
  assert.deepEqual(app.problems,[]);
});
