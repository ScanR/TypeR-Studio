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
