"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const picture=require("./bubble-fixture.cjs");
test("Bubble Reshaper: region, thickness, body, tail, outline and filled gaps",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/reshape.js"),"utf8");
  fs.writeFileSync(path.join(dir,"reshape.js"),source.replace("const api = { analyze,","const api = { findRegion, fillHoles, pieces, distanceTo, pushPull, shrink, analyze,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.waitForFunction(()=>TypeRDesktop.bubbles?.distance(new Uint8Array(1),1,1));
  await app.evaluate("window.bubbleFixture=("+picture+");true");
  for(const kind of ["round","tail","cloud","shout","point","double"]){
    await t.test("Contour handles and pull gestures on "+kind,async()=>{
      const error=await app.evaluate(kind=>{
        const R=TypeRReshape,D=TypeRDesktop,native=D.bubbles;
        const page=bubbleFixture({kind,w:498,h:453});
        const m=R.analyze(page,page.x,page.y);
        if(m.error)throw Error(m.error);
        const point=(v,i)=>[v[2*i],v[2*i+1]];
        // Pattern mode is selectable and can be forced on a tailed bubble.
        m.pattern.valleys=Array.from({length:18},(_,i)=>Math.floor(m.count*i/18));
        for(let i=0;i<36;i++){
          const p=R.startParams(m);
          p.kind=["smooth","corners","pattern"][i%3];
          p.angle=(i%4)*Math.PI/7;
          p.box.right+=i%5*61-144;
          p.box.bottom+=i%4*81-102;
          p.box.left-=i%4*12.2;
          p.box.top-=i%6*16.58;
          if(i%4)p.pulls=[{u:.4,v:.1,dx:73,dy:-12,r:4+i},{u:.93,v:.53,dx:-43,dy:6,r:35}];
          if(i%2===1)p.tip=[130+i,315-i];
          if(i===18&&m.tail){m.tail.a=point(m.points,m.tail.tipIndex);m.tail.b=m.tail.a;}
          let expected;
          try{D.bubbles=null;expected=R.shapeOf(m,p);}
          finally{D.bubbles=native;}
          const actual=native.shape(m,p);
          if(!actual||actual.n!==expected.n||!!actual.inverted!==!!expected.inverted)return {i,n:[expected.n,actual?.n]};
          for(const k of ["x","y","src","angle",...(m.tail?["tipAt"]:[])]){
            const a=actual[k],b=expected[k];
            const j=a.findIndex((v,j)=>v!==b[j]);
            if(j>=0)return {i,k,j,values:[a[j],b[j]]};
          }
        }
        return null;
      },kind);
      assert.equal(error,null,JSON.stringify(error));
    });
  }
  for (const [w,h] of [[1,1],[1,523],[455,1],[100,91],[641,529]]){
    await t.test("Exact distance transforms and components "+w+"×"+h,async()=>{
      const error=await app.evaluate(([w,h])=>{
        const R=TypeRReshape,D=TypeRDesktop;
        const native=D.bubbles;
        const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
        for(const seed of [0,1,2,193,777]){
          const a=Uint8Array.from({length:w*h},(_,i)=>seed<2?seed:(((i%w)*13+(i/w|0)*7)%seed)<2?1:0);
          const color=Float32Array.from({length:3*w*h},(_,i)=>(i*31.9)%230);
          const operations=()=>[R.distanceTo(a,w,h),R.shrink(a,w,h,3),R.grow(a,w,h,1.5),R.fillHoles(a,w,h),R.pieces(a,w,h),R.pushPull(color,a,w,h)];
          let expected;
          try{D.bubbles=null;expected=operations();}finally{D.bubbles=native;}
          const actual=operations();
          for(let i=0;i<4;i++)if(!same(expected[i],actual[i]))return {seed,i};
          if(!same(expected[5],actual[5]))return {seed,i:5};
          if(!same(expected[4].label,actual[4].label)||!same(expected[4].sizes,actual[4].sizes))return {seed,i:4};
        }
        return null;
      },[w,h]);
      assert.equal(error,null,JSON.stringify(error));
    });
  }
  for(const kind of ["ellipse","square","round","cloud","shout","black","tail","spike","point","double","letters","thick","none","thin","white","color","shade","grain","grad","pattern","halo","blank"]){
    await t.test(kind,async()=>{
      const report=await app.evaluate(kind=>{
        const R=TypeRReshape,D=TypeRDesktop;
        const page=bubbleFixture({kind}),native=D.bubbles;
        const inspect=()=>{
          const start=performance.now(),m=R.analyze(page,page.x,page.y);
          const analyzed=performance.now()-start;
          const images=[];
          if(!m.error)for(let k=0;k<4;k++){
            const params=R.startParams(m);
            if(k===1){params.box.left+=54;params.box.top+=23;params.box.right-=21;}
            if(k===2){params.box.top+=14;params.box.bottom+=37;params.angle=.23;params.box.right+=57;}
            if(k===3){params.angle=-.11;params.box.left-=57;params.box.bottom-=43;
              params.pulls=[{u:.7,v:.2,dx:25,dy:49,r:67}];
              if(m.spike||m.tail)params.tip=[179,376];
            }
            const shape=R.shapeOf(m,params);
            const first=performance.now();
            const r=R.render(m,shape,{quick:k===2,cleared:k===3});
            r.elapsed=performance.now()-first;
            if(r.quick){r.rgba=r.rgba.slice();r.gap=r.gap.slice();r.covered=r.covered.slice();}
            r.shape={...shape,spin:null};
            images.push(r);
          }
          return {m,images,analyzed};
        };
        let js;
        try{D.bubbles=null;js=inspect();}finally{D.bubbles=native;}
        let calls=0;
        const render=native.render,pick=native.pick,shape=native.shape;
        let mapped=0;
        D.bubbles.shape=(...args)=>{
          const result=shape(...args);
          if(result)mapped++;
          return result;
        };
        let analyzed=false;
        D.bubbles.pick=(...args)=>{
          const result=pick(...args);
          analyzed=!!(result?.model||result?.error);
          return result;
        };
        D.bubbles.render=(...args)=>{
          const result=render(...args);
          if(result)calls++;
          return result;
        };
        let rust;
        try{rust=inspect();}finally{D.bubbles.render=render;D.bubbles.pick=pick;D.bubbles.shape=shape;}
        if(mapped!==js.images.length)throw Error("Expected Rust to resize "+js.images.length+" outlines, got "+mapped);
        if(!analyzed)throw Error("Expected Rust to inspect the clicked balloon");
        if(calls!==js.images.length)throw Error("Expected Rust to render "+js.images.length+" pictures, got "+calls);
        const diff=(a,b,name)=>{
          if(Object.is(a,b))return;
          if(!a||!b||typeof a!=="object"||typeof b!=="object"){
            const describe=x=>x&&typeof x==="object"?[x.constructor.name,x.length]:x;
            return [name,describe(a),describe(b)];
          }
          if(ArrayBuffer.isView(a)){
            if(a.constructor!==b.constructor||a.length!==b.length)return [name,"size",a.length,b.length];
            const i=a.findIndex((v,i)=>v!==b[i]);
            if(i>=0)return [name,i,a[i],b[i]];
            return;
          }
          for(const k of Object.keys(a)){
            if(k==="elapsed"||k==="analyzed")continue;
            const err=diff(a[k],b[k],name+"."+k);
            if(err)return err;
          }
        };
        return {diff:diff(js,rust,"bubble"),error:rust.m.error,kind:rust.m.kind,spike:!!rust.m.spike,tail:!!rust.m.tail,
          times:[js,rust].map(s=>[s.analyzed,s.images.map(i=>i.elapsed)])};
      },kind);
      assert.ok(!report.diff,JSON.stringify(report).slice(0,390));
      if(kind==="blank")assert.equal(report.error,"background");
      else assert.ok(!report.error,JSON.stringify(report));
      if(kind==="point")assert.ok(report.spike,JSON.stringify(report));
      if(kind==="tail")assert.ok(report.tail,JSON.stringify(report));
      t.diagnostic(kind+" "+JSON.stringify(report));
    });
  }
});
