"use strict";
const {launch,workspace}=require("./driver.cjs");
const assert=require("node:assert/strict"),test=require("node:test");
test("Image Size and screentone display",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  assert.ok(await app.evaluate(()=>TypeRDesktop.rasterReady));
  await t.test("Resampling artwork and its linked mask uses identical geometry, undo restores the originals",async()=>{
    const result=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,ops=PS.ops,w=141,h=107;
      const make=()=>{
        const canvas=PS.newCanvas(w,h),c=canvas.getContext("2d");
        const p=c.createImageData(w,h);
        for(let i=0;i<w*h;i++){
          const v=(i>>2)*11%256;
          p.data.set([v,v,v,255],i*4);
        }
        c.putImageData(p,0,0);
        return canvas;
      };
      const layer={id:9412,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
        bitmap:make(),dx:0,dy:0,mask:{canvas:make(),left:0,top:0,right:w,bottom:h,defaultColor:0}};
      const doc=ops.addDoc({name:"mask.png",path:"new://mask",width:w,height:h,resolution:72,layers:[layer]});
      const original=TypeRDesktop.scalePicture;let count=0;
      TypeRDesktop.scalePicture=(...args)=>{const painted=original(...args);if(painted)count++;return painted;};
      const snapshot=c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data;
      const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
      const first=snapshot(layer.bitmap);
      try{
        ops.resizeImage(78,61,300);
        const resized=doc.state.layers[0],bitmap=snapshot(resized.bitmap);
        const match=same(bitmap,snapshot(resized.mask.canvas));
        const dims=[doc.width,doc.height,doc.resolution,resized.mask.right,resized.mask.bottom];
        ops.undo();
        const restored=doc.width===w&&doc.height===h&&same(first,snapshot(doc.state.layers[0].bitmap));
        ops.redo();
        return {match,restored,redo:same(bitmap,snapshot(doc.state.layers[0].bitmap)),dims,count};
      }finally{TypeRDesktop.scalePicture=original;ops.closeDoc(doc);}
    });
    assert.deepEqual(result,{match:true,restored:true,redo:true,dims:[78,61,300,78,61],count:2});
  });
  await t.test("The original sampling of alternating pixels is retained on strong reductions",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const s=TypeRPhotoshop.newCanvas(16,1),t=TypeRPhotoshop.newCanvas(4,1);
      const c=s.getContext("2d");
      c.fillStyle="black";c.fillRect(0,0,16,1);
      c.fillStyle="white";c.fillRect(8,0,1,1);
      if(!TypeRDesktop.scalePicture(s,t,0,0,4,1))return [];
      return [...t.getContext("2d").getImageData(0,0,4,1).data.filter((_,i)=>!(i%4))];
    }),[0,0,0,0]);
  });
  await t.test("SIMD matches the scalar sampler on all four channels before drawing",async t=>{
    const report=await app.evaluate(async large=>{
      const sampler=async scalar=>{
        const bytes=await __typerTestCall("raster",{scalar});
        if(!WebAssembly.validate(bytes))return null;
        return new WebAssembly.Instance(await WebAssembly.compile(bytes),{math:Math}).exports;
      };
      const a=await sampler(true),b=await sampler(false);
      if(!b)return {unsupported:true};
      const surfaces=[[2,2,1,1],[4,2,2,1],[6,10,3,5],[144,26,72,13],[514,324,257,162],
        // Pad both ends of a one- or two-pixel row, then exercise each
        // possible tail after a group of four enlarged RGBA samples.
        [1,1,1,33],[1,1,19,3],[1,13,20,31],[2,21,29,25],[2,1,18,3],[3,2,11,4],
        [11,17,12,18],[15,17,139,92],[16,8,134,54],[18,37,457,277],
        [5,11,15,12],[23,11,27,19],[15,9,13,16],[19,12,2,5],[21,13,21,5],[19,26,39,26],
        [240,440,121,201],[313,251,481,352],[512,256,512,256],[3,997,17,1009],[232,195,170,155,.875,.125],
        [132,141,175,185,.588,.11],[19,144,31,158,-.23,-.33]];
      if(large)surfaces.push([2400,3500,1200,1750],[1800,2400,1380,1840],[1200,1600,1800,2400]);
      const run=(api,data,sw,sh,w,h,x,y)=>{
        const src=api.plane(0,sw*sh),dst=api.plane(1,w*h);
        new Uint32Array(api.memory.buffer,src,data.length).set(data);
        if(!api.scale_pixels(sw,sh,w,h,x,y,w-x,h-y))throw Error("Rejected scale");
        return new Uint32Array(api.memory.buffer,dst,w*h);
      };
      let pairs=0,bytes=0,seed=155709;
      for(const [w,h,nw,nh,x=0,y=0] of surfaces){
        const src=new Uint32Array(w*h);
        const kinds=["mono","color","ink","translucent"];
        if(w===2*nw&&h===2*nh)kinds.push("mask","clear","islands");
        if(nw>w&&nh>h&&w<256)kinds.push("grid","clear","rim");
        for(const kind of kinds){
          for(let i=0;i<src.length;i++){
            const v=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
            src[i]=kind==="mono"?(v&255)*65793|0xff000000:kind==="color"?v|0xff000000:
                kind==="mask"?v&0xff000000:
                // Alternate transparent and black groups with a single
                // coloured sample anywhere in the 8 by 2 source block.
                kind==="islands"?(i%29===5?v:i%w<32?0:v&0xff000000):
                kind==="grid"?(i%13<3?v|0xff000000:v&0xffffff):
                kind==="clear"?v&0xffffff:
                kind==="rim"?(i%w===0||i%w===w-1?0x0100ffff:v|0xff000000):
                kind==="ink"?(i%2?(i%256)*0x1000000+0x100f09:v|0xff000000):v;
          }
          const ref=run(a,src,w,h,nw,nh,x,y),got=run(b,src,w,h,nw,nh,x,y);
          for(let i=0;i<ref.length;i++)if(ref[i]!==got[i])return {diff:[i,w,h,nw,nh,kind,ref[i],got[i]]};
          bytes+=ref.byteLength;pairs++;
        }
      }
      return {pairs,bytes};
    },!!process.env.TYPER_LARGE_TESTS,90000);
    if(report.unsupported)return t.skip("No SIMD support in this WebView");
    assert.equal(report.diff,undefined);
    assert.equal(report.pairs,process.env.TYPER_LARGE_TESTS?184:169);
    t.diagnostic(report.pairs+" comparisons, "+report.bytes+" bytes");
  });
  await t.test("Half-size sampling, all 1,021 four-pixel sums and one-pixel tails",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const sample=(n,i)=>Math.max(0,Math.min(255,n-255*i));
      const sums=(x,k)=>k===0?x:k===1?1020-x:(x*3+12)%1021;
      const s=TypeRPhotoshop.newCanvas(2042,2),t=TypeRPhotoshop.newCanvas(1021,1);
      const c=s.getContext("2d");
      const data=c.createImageData(2042,2);
      for(let x=0;x<1021;++x)for(let i=0;i<4;i++){
        const at=((i>>1)*2042+x*2+i%2)*4;
        for(let k=0;k<3;k++)data.data[at+k]=sample(sums(x,k),i);
        data.data[at+3]=255;
      }
      c.putImageData(data,0,0);
      if(!TypeRDesktop.scalePicture(s,t,0,0,1021,1))throw Error("No sample");
      const out=t.getContext("2d").getImageData(0,0,1021,1).data;
      const errors=[];
      for(let x=0;x<1021;++x)for(let k=0;k<3;k++){
        const sum=sums(x,k);
        const expected=Math.floor((sum+(sum<511?2:1))/4);
        if(out[x*4+k]!==expected)errors.push([x,k,expected,out[x*4+k]]);
      }
      return errors.slice(0,10);
    }),[]);
  });
  await t.test("Half-size scans retain exact colour rounding through Normal and Multiply on export",async()=>{
    const result=await app.evaluate(require("./scale-fixture.cjs").afterResize,null,60000);
    // Reference from the accelerated Electron editor, measured after
    // drawing the resized translucent layer on a software export target.
    const expected=[
      ["4733b5fd52f26ec5243cb13d3c898a41e45c596290b299bbf60ffaafa4fe342b","ff1175f403d40041980a986424246291a04881b7955286c438ce5b074da47ad1"],
      ["5d24d5ac5eda341cfb6bf4826a83a30120e6e4d36142073c71f6d1d5f4fc558d","f133d082547781936b8ec415196fb84739d57f8a7ebf195b094d7db8ff17571b"],
      ["eda7cdf343ab5f73a6f8b8d2589911df5260d095f7ff98d7d37bea6fbf7216c3","b32e4f5768e19d13ef4a775b1c9aec558704e573e8e1a5fdf8a4b4118399929a"],
      ["d716578bd5e716ec6849bf8d460d38ecf02f25901ac743d3503ce897f0163491","6f867b61dea83342b5256b2d2dedf9a82a5d4ada96a1c4115864a8d5b56854a7"]
    ];
    assert.deepEqual(result.map(r=>[r["source-over"][0],r.multiply[0]]),expected);
  });
  await t.test("One non-grey or translucent pixel keeps its colour and alpha at every position",async()=>{
    const result=await app.evaluate(()=>{
      for(const [w,h]of [[4,7],[9,9],[8,6],[11,7]]){
        const s=TypeRPhotoshop.newCanvas(w,h),c=s.getContext("2d");
        for(const [ww,hh]of [[w+2,h+3],[w-1,h],[w,h-1]]){
          const t=TypeRPhotoshop.newCanvas(ww,hh),d=t.getContext("2d");
          for(const alpha of [false,true])for(let i=0;i<w*h;++i){
            const x=i%w,y=i/w|0;
            c.fillStyle="black";c.fillRect(0,0,w,h);
            if(alpha)c.clearRect(x,y,1,1);
            else{c.fillStyle="#00ff00";c.fillRect(x,y,1,1);}
            if(!TypeRDesktop.scalePicture(s,t,0,0,ww,hh))throw Error("No pixels");
            const v=d.getImageData(0,0,ww,hh).data;
            if(!v.some((a,n)=>alpha?n%4===3&&a<250:n%4===1&&a>5))return [w,h,ww,hh,i,alpha];
          }
        }
      }
      return [];
    });
    assert.deepEqual(result,[]);
  });
  await t.test("The Rust and web detectors agree on fractional greys at all three thresholds",async t=>{
    const report=await app.evaluate(async()=>{
      const list=[];
      for(const scalar of [true,false]){
        const bytes=await __typerTestCall("raster",{scalar});
        if(WebAssembly.validate(bytes))list.push(new WebAssembly.Instance(await WebAssembly.compile(bytes),{math:Math}).exports);
      }
      const D=TypeRDesktop,prior=D.screenDetector;
      const results=[0,0];
      try{
        D.screenDetector=null;
        const w=29,h=15;
        const page=()=>{
          const data=new Uint8ClampedArray(w*h*4);
          return {width:w,height:h,data,getContext:()=>({getImageData:()=>({data})})};
        };
        const a=page(),b=page();
        for(let base=16;base<=188;base+=4)for(let red=0;red<9;red++)for(let pattern=0;pattern<5;pattern++){
          for(let i=0;i<w*h;i++){
            const cx=i%w,cy=i/w|0;
            const on=(cx+cy)%3===1;
            const value=base+(pattern===1&&on?12:pattern===3&&on?1:0);
            const test=pattern===0?value+12:pattern===1?base+22:pattern===2?base+(on?24:-8):
              pattern===3?value+12:base+(on?-10:10);
            a.data.set([value+red,value,value+2,255],i*4);
            b.data.set([test+red,test,test+2,255],i*4);
          }
          const expect=+TypeRScreentones(a,b);
          for(const api of list){
            const one=api.plane(0,w*h),two=api.plane(1,w*h);
            new Uint8Array(api.memory.buffer,one,w*h*4).set(a.data);
            new Uint8Array(api.memory.buffer,two,w*h*4).set(b.data);
            const got=api.screen_detect(w,h);
            if(got!==expect)throw Error([base,red,pattern,expect,got]);
          }
          results[expect]++;
        }
        return {kernels:list.length,results};
      }finally{D.screenDetector=prior;}
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.kernels>=1);
    assert.ok(report.results.every(n=>n>0));
  });
  for(const [w,h]of [[28,12],[13,256],[28,19],[72,79],[113,291],[533,487],[1369,1057]]){
    await t.test("Manual screen, dots, gradients and borders at "+w+" × "+h,async()=>{
      const result=await app.evaluate(({w,h})=>{
        const make=()=>TypeRPhotoshop.newCanvas(w,h);
        const a=make(),b=make();
        const ca=a.getContext("2d"),cb=b.getContext("2d");
        const pa=ca.createImageData(w,h),pb=cb.createImageData(w,h);
        const native=TypeRDesktop.screenDetector;
        let calls=0;
        const detected=[];
        try{
          for(const kind of ["plain","limit","offset","checker","noise","stripe","letters","gradient","edge","color","faint"]){
            let state=315734;
            const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)>>>24)&255;
            for(let i=0;i<w*h;i++){
              const x=i%w,y=i/w|0;
              const a=kind==="noise"?rand():kind==="gradient"?Math.floor(230*x/w):kind==="letters"&&(x%12<2||y%21>18)?0:111;
              const k=kind==="plain"?0:kind==="limit"?12:kind==="faint"?((x+y)%2?16:-16):
                kind==="offset"?13:kind==="stripe"?(x%7===0?36:0):kind==="edge"?(x<2||y<2||x>=w-2||y>=h-2?90:0):
                kind==="gradient"?rand()%27-13:kind==="color"?rand()%121-60:((x+y)%2?18:-18);
              const o=i*4;
              pa.data[o]=pa.data[o+1]=pa.data[o+2]=a;pa.data[o+3]=255;
              pb.data[o]=a+k;pb.data[o+1]=a+(kind==="color"?-k:k);pb.data[o+2]=a+k;pb.data[o+3]=255;
            }
            ca.putImageData(pa,0,0);cb.putImageData(pb,0,0);
            TypeRDesktop.screenDetector=null;
            const expected=TypeRScreentones(a,b);
            TypeRDesktop.screenDetector=(a,b)=>{
              const detected=native(a,b);
              if(typeof detected==="boolean")calls++;
              return detected;
            };
            const actual=TypeRScreentones(a,b);
            if(expected!==actual)throw Error(kind+" differs");
            detected.push(actual);
          }
          return {calls,detected};
        }finally{TypeRDesktop.screenDetector=native;}
      },{w,h},60000);
      assert.equal(result.calls,11);
      assert.equal(result.detected[0],false);
      assert.equal(result.detected[1],false);
      assert.equal(result.detected[2],true);
      assert.equal(result.detected[3],true);
    });
  }
  assert.deepEqual(app.problems,[]);
});

test("The two screentone samples share one readback without changing colour or alpha",
  {skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,PS=TypeRPhotoshop,native=D.screenDetector;
    await D.rasterReady;
    let seen=0,bytes=0;
    for(const [w,h] of [[256,256],[1107,1703],[561,3065]]){
      const source=PS.newCanvas(w,h),ctx=source.getContext("2d");
      const image=ctx.createImageData(w,h);
      for(let i=0;i<w*h;i++){
        const x=i%w,y=i/w|0;
        image.data.set([x%256,y%256,(x+3*y)%256,(x^y)%256],i*4);
      }
      ctx.putImageData(image,0,0);
      D.screenDetector=(half,original,reduce)=>{
        if(!reduce)return native(half,original);
        const {width:w,height:h}=half;
        if(w*h<4096)return;
        const ref=PS.newCanvas(w,h),context=ref.getContext("2d");
        context.imageSmoothingQuality="low";
        context.drawImage(original,0,0,w,h);
        const plain=context.getImageData(0,0,w,h).data;
        const smooth=half.getContext("2d").getImageData(0,0,w,h).data;
        const expected=native(half,ref);
        ref.width=ref.height=0;
        const proto=CanvasRenderingContext2D.prototype,get=proto.getImageData;
        let reads=0,found,match=true;
        try{
          proto.getImageData=function(...args){
            const result=get.apply(this,args);
            reads++;
            if(result.width!==w||result.height!==h*2)match=false;
            for(let i=0;i<plain.length;i++){
              if(result.data[i]!==plain[i]||result.data[i+plain.length]!==smooth[i])match=false;
            }
            bytes+=result.data.length;
            return result;
          };
          found=native(half,original,true);
        }finally{proto.getImageData=get;}
        if(!match||reads!==1||found!==expected)throw Error("Different tone samples at "+w+" × "+h);
        seen++;
        return found;
      };
      try{PS.toned(source);}finally{D.screenDetector=native;}
      source.width=source.height=0;
    }
    return {seen,bytes};
  },undefined,45000);
  assert.ok(report.seen>=3&&report.bytes>1_000_000);
  assert.deepEqual(app.problems,[]);
});

test("The first small view reuses only the screentone levels it displays",
  {skip:process.platform==="win32"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const PS=TypeRPhotoshop,A=TypeRApp,D=TypeRDesktop,{ops}=PS;
    const frame=()=>new Promise(requestAnimationFrame);
    await D.rasterReady;
    const prior=PS.toned,draw=PS.drawReduced;
    const pages=[];
    const width=1201,height=1799;
    let active;
    PS.toned=(source,borrow)=>{
      if(!active||active.checked)return prior(source,borrow);
      const item=active;
      item.checked=true;
      const expected=prior(source);
      const levels=[];
      const actual=prior(source,borrow&&((k)=>{
        const half=borrow(k);
        if(half)levels.push(half);
        return half;
      }));
      if(actual!==expected||!expected)throw Error("Screentone detection changed");
      let from=source;
      for(const canvas of levels){
        const copy=PS.newCanvas(from.width/2,from.height/2);
        PS.halve(from,copy);
        const pixels=c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data;
        const a=pixels(copy),b=pixels(canvas);
        if(a.length!==b.length||a.some((v,i)=>v!==b[i]))throw Error("Stale reduction");
        if(from!==source)from.width=0;
        from=copy;
      }
      if(from!==source)from.width=0;
      item.last=levels.at(-1);
      item.count=levels.length;
      return actual;
    };
    PS.drawReduced=(ctx,canvas,...more)=>{
      if(active?.last===canvas)active.reused=true;
      return draw(ctx,canvas,...more);
    };
    try{
      for(const [i,scale]of [.5,.24,.125,.76,.25].entries()){
        const bitmap=PS.newCanvas(width,height),ctx=bitmap.getContext("2d");
        const img=ctx.createImageData(width,height);
        for(let j=0;j<width*height;j++){
          const tone=(j%width+(j/width|0)+i)%5?240:30;
          img.data[j*4]=img.data[j*4+1]=img.data[j*4+2]=tone;img.data[j*4+3]=255;
        }
        ctx.putImageData(img,0,0);
        const doc=ops.newDocument({name:"Screen",width,height,resolution:72,background:"#ffffff"});
        const layer={bitmap,kind:"raster",id:PS.newId(),name:"Screen",dx:0,dy:0,opacity:1,blend:"normal",visible:true};
        ops.setLayers([layer],"Tones",{activeIds:[layer.id]});
        A.zoomTo(scale/window.devicePixelRatio);
        active={count:0,reused:false};
        await frame();await frame();
        pages.push([active.count,active.reused,!!active.checked]);
        active=null;
        ops.closeDoc(doc);
      }
    }finally{PS.toned=prior;PS.drawReduced=draw;}
    return pages;
  },null,30000);
  assert.deepEqual(report,[[1,true,true],[2,true,true],[2,false,true],[0,false,true],[2,true,true]]);
  assert.deepEqual(app.problems,[]);
});
