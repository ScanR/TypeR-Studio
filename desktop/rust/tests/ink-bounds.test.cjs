"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Gradient origins, the transform frame and PSD all use the same last non-transparent pixel",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.equal(await app.evaluate(()=>TypeRDesktop.rasterReady),true);
  const count=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,ops=PS.ops;
    const doc=ops.newDocument({name:"Bounds",width:800,height:640,resolution:72,background:"#ffffff"});
    let seed=127;
    const index=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
    let count=0;
    try{
      for(const size of [[1,37],[17,1],[9,9],[31,2],[32,30],[63,97],[384,451],[1185,931]]){
        const [width,height]=size;
        const repetitions=width>1000?14:48;
        for(let i=0;i<repetitions;i++){
          const canvas=PS.newCanvas(width,height);
          const ctx=canvas.getContext("2d",{willReadFrequently:true});
          const data=ctx.createImageData(width,height);
          const ink=new Uint32Array(data.data.buffer);
          ink.fill(0x0000ff32);
          const coords=Array.from({length:i%7},()=>[index(width),index(height)]);
          if(i===3)coords.push([0,0],[width-1,height-1]);
          if(i===4)coords.push([width-1,height-1]);
          for(const [x,y]of coords)ink[y*width+x]=0x01110233;
          ctx.putImageData(data,0,0);
          const expected=coords.length?[Math.min(...coords.map(p=>p[0])),Math.min(...coords.map(p=>p[1])),
            Math.max(...coords.map(p=>p[0]))+1,Math.max(...coords.map(p=>p[1]))+1]:null;
          const render=PS.alphaBounds(canvas);
          const raw=TypeRDesktop.inkBounds(data.data,width,height);
          const layer=PS.newRaster("test",{bitmap:canvas,left:-17,top:11});
          const placed=ops.pixelBox(layer,doc);
          const norm=(r,ox=0,oy=0)=>r?[r.left-ox,r.top-oy,r.right-ox,r.bottom-oy]:r;
          const samples=[norm(render),norm(raw),norm(placed,-17,11)];
          if(samples.some(p=>JSON.stringify(p)!==JSON.stringify(expected)))
            throw Error(JSON.stringify({size,i,samples,expected}));
          canvas.width=0;count++;
        }
      }
    }finally{ops.closeDoc(doc);}
    return count;
  },null,40000);
  assert.equal(count,350);
  assert.deepEqual(app.problems,[]);
});
test("Thin frame probes find ink beyond blank corners and ask for a full scan on wider margins",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,D=TypeRDesktop,doc=PS.ops.newDocument({name:"Edges",width:800,height:640,resolution:72});
    let direct=0,all=0,bytes=0;
    try{
      for(const cpu of [true,false])for(const [w,h]of [[3,11791],[7911,4],[147,119],[337,928],[1901,671]]){
        const bitmap=PS.newCanvas(w,h),ctx=bitmap.getContext("2d",{willReadFrequently:cpu});
        for(const [a,b,c,d]of [[0,0,0,0],[1,1,1,1],[2,4,0,3],[7,7,6,6],[1,6,7,2],[8,0,1,0],[3,9,4,2],[0,7,9,2],[17,18,19,20]]){
          const l=a,t=b,r=w-c,q=h-d;
          if(r<=l||q<=t)continue;
          ctx.clearRect(0,0,w,h);
          ctx.fillStyle="rgba(1,2,3,0.004)";
          const cx=(l+r-1)>>1,cy=(t+q-1)>>1;
          for(const [x,y]of [[l,cy],[r-1,cy],[cx,t],[cx,q-1]])ctx.fillRect(x,y,1,1);
          const get=ctx.getImageData;
          let count=0;
          ctx.getImageData=function(...args){count+=args[2]*args[3];return get.apply(this,args);};
          const box=D.frameEdges(bitmap);
          ctx.getImageData=get;
          bytes+=count*4;
          if(count>16*(w+h))throw Error("Read the entire frame");
          if(box){
            const got=[box.left,box.top,box.right,box.bottom];
            if(got.join()!==[l,t,r,q].join())throw Error(JSON.stringify({w,h,cpu,box,l,t,r,q}));
            direct++;
          }else if(Math.max(a,b,c,d)<8)throw Error("Could have used a strip");
          all++;
        }
        ctx.clearRect(0,0,w,h);
        if(D.frameEdges(bitmap)!==null)throw Error("Blank picture was not checked");
        bitmap.width=0;
      }
    }finally{PS.ops.closeDoc(doc);}
    return {all,direct,bytes};
  });
  t.diagnostic(JSON.stringify(report));
  assert.ok(report.all>50&&report.direct>=34);
  assert.deepEqual(app.problems,[]);
});
