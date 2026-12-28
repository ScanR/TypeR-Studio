"use strict";
const {launch,workspace}=require("./driver.cjs");
const test=require("node:test"),assert=require("node:assert/strict");

test("Image Size uses bounded strips without shifting sample centres",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async large=>{
    const D=TypeRDesktop;
    await D.rasterReady;
    const cases=[
      [1748,1240,874,620],[989,737,1601,1207],[1133,1907,909,1103,.8,.125],
      [583,1067,1329,1881,.34375,.93359],[2211,997,1728,1439],
      [1,60000,20,60000],[60000,1,59999,24,.25,.5]
    ];
    if(large)cases.push([2400,3500,1200,1750],[1800,2400,1380,1840],[1200,1600,1800,2400]);
    const scalar=new WebAssembly.Instance(await WebAssembly.compile(
      await __typerTestCall("raster",{scalar:true})),{math:Math}).exports;
    let seed=8123,pairs=0,bytes=0,writes=0,reads=0,peakPixels=0;
    for(const [sw,sh,w,h,x=0,y=0]of cases){
      const size=sw*sh;
      for(const mode of ["paper","cover","mask","midpoint"]){
        const src=scalar.plane(0,size),dst=scalar.plane(1,w*h);
        const data=new Uint32Array(scalar.memory.buffer,src,size);
        for(let i=0;i<size;i++){
          const v=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          data[i]=mode==="paper"?(v&255)*65793|0xff000000:mode==="cover"?v|0xff000000:
            mode==="midpoint"&&i<size*.5?(v&255)*65793|0xff000000:v;
        }
        const original=data.slice();
        if(!scalar.scale_pixels(sw,sh,w,h,x,y,w-x,h-y))throw Error("Invalid reference size");
        const ref=new Uint8Array(scalar.memory.buffer,dst,w*h*4);
        for(const frequently of [true,false]){
          let stop=0,cols=0,inputs=0;
          const source={width:sw,height:sh,getContext:()=>({
            getContextAttributes:()=>({willReadFrequently:frequently}),
            getImageData:(left,top,width,height)=>{
              if(left!==0||width!==sw||top+height>sh||top<0)throw Error("Invalid source rows");
              reads++;inputs++;
              if(frequently)peakPixels=Math.max(peakPixels,sw*height);
              return {data:new Uint8ClampedArray(original.buffer,top*sw*4,sw*height*4)};
            }
          })};
          let mismatch;
          const target={width:w,height:h,getContext:()=>({
            putImageData:(image,left,top)=>{
              if(left!==0||image.width!==w||top!==stop)throw Error("Missing strip");
              const a=image.data;cols++;writes++;
              for(let i=0;i<a.length;i++){
                if(a[i]!==ref[top*w*4+i]){
                  mismatch||={sw,sh,w,h,x,y,mode,frequently,top,i,actual:a[i],expected:ref[top*w*4+i]};
                  break;
                }
              }
              stop+=image.height;
              bytes+=a.length;
              peakPixels=Math.max(peakPixels,a.length/4);
            }
          })};
          const ok=D.scalePicture(source,target,x,y,w-x,h-y);
          if(mismatch)return {mismatch};
          if(!ok||stop!==h||cols<2||(!frequently&&inputs!==1))return {wrong:{sw,sh,h,w,ok,cols,stop,inputs,mode}};
          pairs++;
        }
      }
    }
    // A failed read leaves a clean canvas for the normal drawImage path.
    let count=0,cleaned=false;
    const bad={width:1800,height:1800,getContext:()=>({
      getContextAttributes:()=>({willReadFrequently:true}),
      getImageData:(_,y,w,h)=>{if(count)throw Error("interrupted");return {data:new Uint8Array(w*h*4)};}
    })};
    const target={width:1300,height:1300,getContext:()=>({
      putImageData:image=>{count+=image.height;},
      clearRect:(left,top,w,h)=>{cleaned=left===0&&top===0&&w===1300&&h===count;}
    })};
    const ok=D.scalePicture(bad,target,0,0,1300,1300);
    return {pairs,bytes,reads,writes,peakPixels,ok,cleaned};
  },!!process.env.TYPER_LARGE_TESTS,120000);
  t.diagnostic(JSON.stringify(report));
  assert.equal(report.mismatch,undefined);
  assert.equal(report.wrong,undefined);
  assert.equal(report.pairs,(process.env.TYPER_LARGE_TESTS?10:7)*8);
  assert.ok(report.peakPixels<1024*1024);
  assert.equal(report.ok,false);
  assert.equal(report.cleaned,true);
  assert.deepEqual(app.problems,[]);
});
test("The renderer streams a 60 MP page without a full-frame scratch buffer",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop;
    await D.rasterReady;
    // A tall webtoon. The source is procedural to make any unexpectedly
    // large read fail, including a GPU read for the whole page.
    const source={width:2000,height:30000};
    const target={width:1000,height:15000};
    let read=0,written=0,bytes=0,peakBytes=0;
    source.getContext=()=>({
      getContextAttributes:()=>({willReadFrequently:false}),
      getImageData:(x,y,w,h)=>{
        if(x!==0||y!==read||w!==source.width||h<=0||w*h>1024*1024)throw Error("Read exceeds strip budget");
        read+=h;
        const pixels=new Uint32Array(w*h);
        for(let i=0;i<h;i++)pixels.fill(0xff000000|((y+i)>>1)*65793&0xffffff,i*w,(i+1)*w);
        peakBytes=Math.max(peakBytes,pixels.byteLength);
        return {data:new Uint8Array(pixels.buffer)};
      }
    });
    let mismatch;
    target.getContext=()=>({putImageData:(image,x,y)=>{
      if(x!==0||y!==written||image.width!==target.width)throw Error("Out of order output");
      const data=new Uint32Array(image.data.buffer,image.data.byteOffset,image.data.length/4);
      for(let j=0;j<image.height;j++){
        const expected=(0xff000000|(y+j)*65793&0xffffff)>>>0;
        for(let i=0;i<image.width;i++)if(data[j*image.width+i]!==expected)mismatch||=[y+j,i];
      }
      bytes+=data.byteLength;
      written+=image.height;
    }});
    const result=D.scalePicture(source,target,0,0,target.width,target.height);
    source.height=34000;
    const rejected=!D.scalePicture(source,target,0,0,target.width,target.height);
    return {read,written,peakBytes,result,rejected,bytes,mismatch};
  },null,40000);
  assert.ok(report.result&&report.rejected);
  assert.equal(report.mismatch,undefined);
  assert.equal(report.read,30000);
  assert.equal(report.written,15000);
  assert.equal(report.bytes,60000000);
  assert.ok(report.peakBytes<4194304);
  t.diagnostic(JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});

test("Halving a scan reads each pair of rows once and preserves every visible component",
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop;
    await D.rasterReady;
    let reads=0,peak=0,compared=0;
    for(const cpu of [true,false]){
      const w=1454,h=2166;
      const source=cpu?PS.pixelCanvas(w,h):PS.newCanvas(w,h);
      const target=PS.newCanvas(w/2,h/2);
      const ctx=source.getContext("2d"),raw=ctx.createImageData(w,h);
      const samples=new Uint32Array(raw.data.buffer);
      for(let i=0;i<samples.length;i++){
        const colour=(Math.imul(i,94617913)^(i<<9))>>>0;
        const x=i%w;
        samples[i]=x<w/4?colour|0xff000000:x<w/2?colour:x<w*3/4?colour&0xff000000:0;
      }
      ctx.putImageData(raw,0,0);
      const original=ctx.getImageData,visible=(data,i)=>i%4===3?data[i]:Math.round(data[i]*data[(i&~3)+3]/255);
      const src=original.call(ctx,0,0,w,h).data;
      let next=0;
      ctx.getImageData=function(x,y,width,height){
        if(x!==0||y!==next||width!==w||!height||height%2||height+y>h)throw Error("Read outside a band");
        reads++;peak=Math.max(peak,width*height);next+=height;
        return original.call(ctx,x,y,width,height);
      };
      if(!D.scalePicture(source,target,0,0,w/2,h/2)||next!==h)throw Error("Missed scan rows "+next);
      const result=target.getContext("2d").getImageData(0,0,w/2,h/2).data;
      for(let y=0,d=0;y<h;y+=2)for(let x=0;x<w;x+=2)for(let c=0;c<4;c++,d++){
        const p=(y*w+x)*4+c;
        const sum=visible(src,p)+visible(src,p+4)+visible(src,p+4*w)+visible(src,p+4*w+4);
        const expected=(sum+(sum<511?2:1))>>2;
        if(visible(result,d)!==expected)throw Error("Wrong half sample "+[cpu,x,y,c,sum,expected,visible(result,d)]);
      }
      compared+=result.length;
      source.width=target.width=0;
    }
    return {reads,peak,compared};
  },null,30000);
  assert.equal(report.compared,1454*2166*2);
  assert.ok(report.peak<=1024*1024,"Too many pixels in one read: "+report.peak);
  t.diagnostic(JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});
