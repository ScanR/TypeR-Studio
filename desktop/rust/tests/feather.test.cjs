"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Feathered selections fade into transparency outside the canvas",{skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop;
    window.checkFeather=(w,h,sigma)=>{
      const ctx=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      const data=ctx.createImageData(w,h);
      const n=w*h;
      for(let i=0;i<n;i++)data.data[4*i+3]=i<n/3?255:(i*137+(i*29%31)*67)&255;
      ctx.putImageData(data,0,0);
      const out=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      if(!TypeRDesktop.featherAlpha(ctx.canvas,out,w,h,sigma))throw Error("Native feather unavailable");
      const rgba=out.getImageData(0,0,w,h).data;
      const a=Uint8Array.from({length:n},(_,i)=>data.data[i*4+3]);
      const radius=Math.ceil(3*sigma);
      const weights=Array.from({length:2*radius+1},(_,i)=>Math.exp(-((i-radius)**2)/(2*sigma**2)));
      const total=weights.reduce((x,y)=>x+y);
      const pass=(input,width,height,horizontal)=>{
        const output=new Uint8Array(input.length);
        for(let y=0;y<height;y++)for(let x=0;x<width;x++){
          let sum=0;
          for(let offset=-radius;offset<=radius;offset++){
            const i=x+(horizontal?offset:0),j=y+(horizontal?0:offset);
            if(i>=0&&i<width&&j>=0&&j<height)sum+=input[j*width+i]*weights[radius+offset];
          }
          output[y*width+x]=Math.round(sum/total);
        }
        return output;
      };
      const expected=pass(pass(a,w,h,true),w,h,false);
      let max=0;
      for(let i=0;i<n;i++)max=Math.max(max,Math.abs(expected[i]-rgba[4*i+3]));
      if(max>1)throw Error("Feather differs by "+max);
      return max;
    };
  });
  for(const [w,h]of [[1,94],[113,1],[147,174],[513,63]])for(const sigma of [.12,.45,.6,1,1.9,3.8,4]){
    await t.test(w+"×"+h+" at "+sigma+" px",()=>app.evaluate(args=>checkFeather(...args),[w,h,sigma]));
  }
  await t.test("selection boundary matches Electron on narrow, wide and downsampled contours",async()=>{
    // The alpha-only input is identical on every canvas backend. The first
    // half contains all shades of gray and the second only black or white.
    // These are the pixel and threshold digests of the Electron reference.
    const result=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,w=97,h=147;
      const c=PS.newCanvas(w,h),ctx=c.getContext("2d",{willReadFrequently:true});
      const dst=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      const source=ctx.createImageData(w,h);
      let seed=889899;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        source.data[4*(y*w+x)+3]=y<h/2?seed>>>24:seed>>>31?255:0;
      }
      ctx.putImageData(source,0,0);
      const sizes=[.41,.5,.75,.9,1,1.3,1.5,2,2.4,2.7,3.8,4,4.1,5,8,11,36,55,113,400];
      const exact=new Set([.5,1.3,1.5,2,3.8,4,4.1,5,8,11,36,55]);
      const boundary=new Uint8Array(sizes.length*w*h),alpha=new Uint8Array(exact.size*w*h);
      let pos=0,all=0;
      for(const size of sizes){
        if(!TypeRDesktop.featherAlpha(c,dst,w,h,size))throw Error("Contour unavailable");
        const data=dst.getImageData(0,0,w,h).data;
        const keep=exact.has(size);
        for(let i=3;i<data.length;i+=4){
          boundary[all++]=Number(data[i]>=128);
          if(keep)alpha[pos++]=data[i];
        }
      }
      const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
      return {boundary:await digest(boundary),alpha:await digest(alpha)};
    });
    assert.equal(result.boundary,"f9cd9a28d8d30a3badf8ad8041cd06c582bf91907027d60282994300849a8d79");
    assert.equal(result.alpha,"b364fc920db4adaf6edacbefbc5066b9c48ee45608da1c0785aa9e0c7d82b882");
  });
  await t.test("fractional samples keep the same selection across texture-size boundaries",async()=>{
    // Binary membership recorded from the accelerated Electron editor.
    // The same cases exercise the portable kernel and all SIMD lanes.
    const rows=await app.evaluate(async()=>{
      const fixtures=[
        [1024,211,[.75,1,1.5,2.4,3.8,4]],
        [2611,207,[.75,1.5,2.4,2.7,3.8]],
        [4200,67,[.75,1,1.5,2.4,3.8,8]],
        [89,4201,[.75,1.3,1.5,2.4,3.8,4,8]]
      ];
      const result=[];
      for(const scalar of [true,false]){
        const bytes=await __typerTestCall("raster",{scalar});
        if(!scalar&&!WebAssembly.validate(bytes))continue;
        const {exports:core}=(await WebAssembly.instantiate(bytes,{math:Math})).instance;
        const hashes=[];
        for(const [w,h,sizes] of fixtures){
          const n=w*h,source=new Uint8Array(4*n),mask=new Uint8Array(n*sizes.length);
          let seed=889899;
          for(let i=0;i<n;i++){
            seed=(Math.imul(seed,1664525)+1013904223)>>>0;
            source[i*4+3]=Math.floor(i/w)<h/2?seed>>>24:seed>>>31?255:0;
          }
          const pointer=core.plane(0,n);
          let at=0;
          for(const sigma of sizes){
            new Uint8Array(core.memory.buffer,pointer,4*n).set(source);
            if(!core.feather_alpha(w,h,sigma))throw Error("Feather unavailable");
            const data=new Uint8Array(core.memory.buffer,pointer,4*n);
            for(let i=3;i<data.length;i+=4)mask[at++]=Number(data[i]>=128);
          }
          const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",mask));
          hashes.push(Array.from(digest,x=>x.toString(16).padStart(2,"0")).join(""));
        }
        result.push(hashes);
      }
      return result;
    });
    assert.ok(rows.length);
    for(const hashes of rows)assert.deepEqual(hashes,[
      "43561b6f6c7ffe09aec8868b37e4efde0ee60aef47d8d67ec90bc6b619bded27",
      "67a776b53f632f8da3631c7d5bf4507a129f6b7f8742716ce438a8bc7e57ba28",
      "eefa49c8da6a68d2fe844366fa38c1846fc1031291d0d9977a6dfe411b6a4c08",
      "eea2cc0ebdc988b25c772508274a8f2c5087b18ada7b7adfe6cc3e2ce9d88d26"
    ]);
  });
  await t.test("the contour preserves fractional alpha through the first reduction",async()=>{
    // Alpha bytes from Electron on either side of the near-identity cutoff.
    // These radii also exercise the three-quarter texture allocation and
    // values close to a tie in both Gaussian passes.
    const digest=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,w=1280,h=117,n=w*h;
      const sizes=[.7,1.05,3.2,4,4.0001,4.0009,4.001,4.004,8,24,55,80];
      const input=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      const dst=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:true});
      const image=input.createImageData(w,h);
      let seed=889899;
      for(let i=0;i<n;i++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        image.data[i*4+3]=Math.floor(i/w)<h/2?seed>>>24:seed>>>31?255:0;
      }
      input.putImageData(image,0,0);
      const alpha=new Uint8Array(sizes.length*n);
      let at=0;
      for(const sigma of sizes){
        if(!TypeRDesktop.featherAlpha(input.canvas,dst,w,h,sigma))throw Error("Feather unavailable");
        const rgba=dst.getImageData(0,0,w,h).data;
        for(let i=3;i<rgba.length;i+=4)alpha[at++]=rgba[i];
      }
      const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",alpha));
      return Array.from(bytes,v=>v.toString(16).padStart(2,"0")).join("");
    });
    assert.equal(digest,"bf1a054458ab94d058d2f0eaca0d6f461b318781875d6d97e9b1f3f0abad7aa7");
  });
  await t.test("the last reduction covers both ends and every overlapping vector tail",async t=>{
    const report=await app.evaluate(async()=>{
      const compile=async scalar=>{
        const bytes=await __typerTestCall("raster",{scalar});
        if(!scalar&&!WebAssembly.validate(bytes))return null;
        return (await WebAssembly.instantiate(bytes,{math:Math})).instance.exports;
      };
      const a=await compile(true),b=await compile(false);
      if(!b)return null;
      let seed=341,checked=0;
      for(const w of [1,15,16,17,33,49,61,72,101,181,207,371,1897]){
        const h=w===1?1019:w<50?177:137,n=w*h;
        const pixels=new Uint32Array(n);
        for(let i=0;i<n;i++)pixels[i]=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        for(const sigma of [4.001,4.1,7.99,8,8.01,8.5,8.88,8.90,9,16.3,17.65,32.1,36]){
          const run=core=>{
            const p=core.plane(0,n);
            new Uint32Array(core.memory.buffer,p,n).set(pixels);
            if(!core.feather_alpha(w,h,sigma))throw Error("Feather unavailable");
            return new Uint32Array(core.memory.buffer,p,n);
          };
          const expected=run(a),actual=run(b);
          for(let i=0;i<n;i++)if(expected[i]!==actual[i])throw Error([w,h,sigma,i,actual[i],expected[i]]);
          checked+=n;
        }
      }
      return checked;
    });
    if(!report){t.skip("WebAssembly SIMD unavailable");return;}
    assert.ok(report>5_000_000);
  });
  await t.test("the Pen softens a path across a page edge, undo and redo keep the same mask",async()=>{
    const result=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,{ops}=PS,w=615,h=230;
      const doc=ops.newDocument({name:"Selection.psd",width:w,height:h,resolution:72,background:"#fff"});
      const knots=[[0,0],[437,0],[437,208],[0,208]].map(p=>({points:[...p,...p,...p]}));
      ops.setWorkPath({paths:[{knots,operation:"combine",open:false}]});
      let called=0;
      const native=TypeRDesktop.featherAlpha;
      TypeRDesktop.featherAlpha=(...args)=>{
        const r=native(...args);if(r)called++;
        return r;
      };
      if(!ops.selectPath("replace",{antiAlias:false,feather:1}))throw Error("Selection failed");
      const selection=doc.state.selection,alpha=selection.mask.alpha;
      ops.undo();
      const undone=!doc.state.selection;
      ops.redo();
      const soft=doc.state.selection.mask.alpha;
      TypeRDesktop.featherAlpha=native;
      return {called,undone,same:soft.length===alpha.length&&soft.every((v,i)=>v===alpha[i]),
        edge:alpha[14],inside:alpha[13*selection.mask.width+7]};
    });
    assert.ok(result.called>0&&result.undone&&result.same,JSON.stringify(result));
    assert.ok(Math.abs(result.edge-179)<=1,JSON.stringify(result));
    assert.equal(result.inside,255);
  });
  assert.deepEqual(app.problems,[]);
});

test("A feathered mask reads its own alpha with the original transparent or opaque border",{skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const source=await(await fetch("photoshop.js")).text(),PS=TypeRPhotoshop;
    const a=source.indexOf("  const canFilter ="),b=source.indexOf("  const maskPicture =",a);
    if(a<0||b<=a)throw Error("Mask filter was not found");
    const make=Function("newCanvas","window",source.slice(a,b)+"\nreturn softenedMask;");
    const run=(filter,hook,picture,density,sigma)=>{
      let canvases=0;
      const soft=make((w,h)=>{canvases++;return PS.newCanvas(w,h);},{TypeRDesktop:{featherAlpha:filter,featherMask:hook}});
      const painted=soft(picture,density,sigma),canvas=painted.canvas;
      const pad=Math.ceil(sigma*3)+2;
      if(painted.x!==picture.x-pad||painted.y!==picture.y-pad||canvas.width!==picture.canvas.width+2*pad||
         canvas.height!==picture.canvas.height+2*pad||painted.outside!==1-density*(1-picture.outside)||
         painted!==soft(picture,density,sigma))throw Error("Incorrect mask bounds or cache");
      const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
      PS.releaseCanvas(canvas);
      return {data,canvases};
    };
    let samples=0,pixels=0,direct=0;
    for(const [w,h,read] of [[1,83,false],[91,1,true],[303,159,true],[480,513,false],[1601,355,true]]){
      const ctx=PS.newCanvas(w,h).getContext("2d",{willReadFrequently:read});
      const image=ctx.createImageData(w,h);
      const words=new Uint32Array(image.data.buffer);
      for(let i=0;i<words.length;i++)words[i]=(Math.imul(i,3735937)^Math.imul(i%173,19231))>>>0;
      ctx.putImageData(image,0,0);
      if(!read){
        ctx.globalCompositeOperation="xor";
        ctx.beginPath();ctx.arc(w/2,h/2,Math.max(1,w/3),0,Math.PI*2);ctx.fill();
      }
      const before=ctx.getImageData(0,0,w,h).data;
      for(const outside of [0,1])for(const sigma of [.12,.6,1,1.5,4,4.1,7,36]){
        const picture={x:-19,y:72,outside,canvas:ctx.canvas};
        const filter=TypeRDesktop.featherAlpha;
        const expected=run(filter,null,picture,1,sigma);
        const compare=(result,n)=>{
          if(result.canvases!==n)throw Error("Unexpected number of surfaces "+result.canvases);
          const data=result.data;
          for(let j=0;j<data.length;j++)if(data[j]!==expected.data[j])throw Error([w,h,read,sigma,outside,j,data[j],expected.data[j]]);
          pixels+=data.length/4;samples++;
        };
        const hook=(...args)=>{
          if(!TypeRDesktop.featherMask(...args))throw Error("Native padding refused");
          direct++;
          return true;
        };
        compare(run(filter,hook,picture,1,sigma),1);
        if(sigma===4.1){
          compare(run(filter,()=>false,picture,1,sigma),3);
          const partial=run(filter,()=>{throw Error("A partial density needs compositing");},picture,.63,sigma);
          if(partial.canvases!==3)throw Error("Density not composited");
        }
      }
      const after=ctx.getImageData(0,0,w,h).data;
      if(!before.every((x,i)=>x===after[i]))throw Error("Source mask was modified");
      PS.releaseCanvas(ctx.canvas);
    }
    return {samples,pixels,direct};
  },undefined,90000);
  assert.equal(report.samples,90);
  assert.equal(report.direct,80);
  t.diagnostic(JSON.stringify(report));
  assert.deepEqual(app.problems,[]);
});
