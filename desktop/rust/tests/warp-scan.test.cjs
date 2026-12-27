"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Clipping, grayscale and SIMD projections agree with scalar transforms for the whole layer",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async size=>{
    const parts=await Promise.all([true,false].map(async scalar=>{
      const module=await WebAssembly.compile(await __typerTestCall("raster",{scalar}));
      return new WebAssembly.Instance(module,{math:Math}).exports;
    }));
    let opaque=0,bytes=0;
    let seed=5235;
    const rand=n=>(seed=Math.imul(seed,1664525)+1013904223>>>0)%n;
    for(let i=0;i<size;i++){
      const w=2+rand(173),h=2+rand(127);
      const x=rand(w>>1),y=rand(h>>1),sw=w+x+rand(w),sh=h+y+rand(h);
      const angle=i%10===0?0:i%5===0?Math.PI/2:(rand(3842)/721-1.6);
      const shear=i%5===2?rand(8453)/3012:0;
      let sx=(1+rand(406))/182,sy=(1+rand(314))/123;
      if((i%8)<3)sx=-sx;
      if(i%13>8)sy=-sy;
      const [a,b,c,d]=i%16===3?[.5,0,0,-1]:[sx*Math.cos(angle),sx*Math.sin(angle),-sy*Math.sin(angle+shear),sy*Math.cos(angle+shear)];
      const xs=[0,a*w,c*h,a*w+c*h],ys=[0,b*w,d*h,b*w+d*h];
      const e=1-Math.floor(Math.min(...xs))+rand(523)/312,f=1-Math.floor(Math.min(...ys))+rand(843)/419;
      const ww=1+Math.ceil(Math.max(...xs)+e),hh=1+Math.ceil(Math.max(...ys)+f);
      const input=new Uint32Array(sw*sh);
      const gray=i%3===0,solid=i%5===1||gray;
      for(let n=0;n<input.length;n++){const q=rand(2**32);input[n]=gray?(q&255)*65793|0xff000000:solid?q|0xff000000:q;}
      if(solid)opaque++;
      const images=parts.map(api=>{
        const src=api.plane(0,input.length),dst=api.plane(1,ww*hh);
        new Uint32Array(api.memory.buffer,src,input.length).set(input);
        if(!api.transform_pixels(sw,sh,ww,hh,x,y,w,h,a,b,c,d,e,f,i%3))throw Error("Rejected "+i);
        return new Uint8Array(api.memory.buffer,dst,4*ww*hh);
      });
      const first=images[0];
      for(const image of images.slice(1)){
        const packed=new Uint32Array(first.buffer,first.byteOffset,first.length/4);
        const observed=new Uint32Array(image.buffer,image.byteOffset,image.length/4);
        for(let n=0;n<packed.length;n++){
          if(packed[n]!==observed[n]){
            throw Error(JSON.stringify({i,n,sw,sh,ww,hh,x,y,w,h,a,b,c,d,e,f,expected:packed[n],actual:observed[n]}));
          }
        }
      }
      bytes+=first.length;
    }
    return {size,bytes,opaque};
  },process.env.TYPER_LARGE_TESTS?1024:180,60000);
  t.diagnostic(JSON.stringify(report));
  assert.ok(report.bytes>=5000000);
  assert.deepEqual(app.problems,[]);
});
test("A reduced live layer keeps the committed line screen and letter edges",{skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,ops=PS.ops,w=1031,h=1025;
    const source=PS.pixelCanvas(w,h),pen=source.getContext("2d");
    const page=PS.newCanvas(w,h),view=page.getContext("2d");
    const image=pen.createImageData(w,h),data=new Uint32Array(image.data.buffer);
    let seed=97657;
    for(let i=0;i<data.length;i++){
      const n=seed=Math.imul(seed,1664525)+1013904223>>>0,x=i%w,y=i/w|0;
      data[i]=x<w/2?(y<h/2?n|0xff000000:n):y<h/2?((x+2*y)%7>2?0xffffffff:0xff000000):(x&255)*65793|0xff000000;
    }
    data[0]=data[data.length-1]=0xff666666;
    pen.putImageData(image,0,0);
    const layer=PS.newRaster("Ink",{bitmap:source}),out=[];
    const doc=ops.addDoc({name:"angle.psd",path:"new://angle",width:w,height:h,resolution:72,layers:[layer]});
    const capture=()=>view.getImageData(0,0,w,h).data;
    try{
      for(const [a,b,c,d]of [[.64,.15,-.15,.64],[.5,0,0,.5],[.43,0,0,.7],[.14,.11,-.11,.14],[.3,.15,-.5,1.25]]){
        const m=[a,b,c,d,Math.floor(w*(1-a)/2-c*h/2),Math.floor(h*(1-d)/2-b*w/2)];
        const quality=view.imageSmoothingQuality;
        ops.setLiveTransform([layer.id],m);
        PS.paintDoc(doc,view,{screen:true});
        const preview=capture();
        if(view.imageSmoothingQuality!==quality)throw Error("Next tool inherited preview quality");
        ops.setLiveTransform(null);
        ops.transformLayers([layer.id],m,"Free Transform");
        PS.paintDoc(doc,view);
        const placed=capture();
        ops.undo();
        let delta=0,visible=0;
        for(let i=0;i<preview.length;i++){
          const alpha=i|3;
          if(!preview[alpha]&&!placed[alpha])continue;
          delta+=Math.abs(i===alpha?placed[i]-preview[i]:Math.round(placed[i]*placed[alpha]/255)-Math.round(preview[i]*preview[alpha]/255));
          visible++;
        }
        out.push(delta/visible);
      }
    }finally{ops.closeDoc(doc);}
    return out;
  },null,30000);
  t.diagnostic(JSON.stringify(report));
  assert.ok(report.every(mean=>Number.isFinite(mean)&&mean<2));
  assert.deepEqual(app.problems,[]);
});
