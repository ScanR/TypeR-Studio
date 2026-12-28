"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const make=require("./stylus-fixture.cjs");
test("Ink placement, pressure curves and tapered replay in Rust",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("globalThis.preparePen=("+make+")");
  for(let code=0;code<(process.env.TYPER_LARGE_TESTS?180:72);code++){
    await t.test("recipe "+code+" / order "+code%6+" / "+["stamp","spray","ribbon"][Math.floor(code/6)%3],async()=>{
      const diff=await app.evaluate(code=>{
        const {brush,options,points}=preparePen(code,code>=72);
        const api=TypeRDesktop.beginBrush;
        const actual=TypeRBrushEngine.begin(brush,options);
        if(!actual.composite)throw Error("Bridge did not take this brush");
        let control;
        try{TypeRDesktop.beginBrush=null;control=TypeRBrushEngine.begin(brush,options);}
        finally{TypeRDesktop.beginBrush=api;}
        const w=170,h=143;
        const a=new Float32Array(w*h*4),b=new Float32Array(w*h*4);
        for(let i=0;i<=points.length;i++){
          const apply=s=>i===points.length?s.end():s.add(...points[i]);
          const p=apply(actual),q=apply(control);
          if(JSON.stringify([p,actual.bounds])!==JSON.stringify([q,control.bounds]))return {i,p,q,bounds:actual.bounds,expect:control.bounds};
          if((i%5!==0||i>0&&i%13===0)&&i<points.length-1)continue;
          for(const [s,out] of [[actual,a],[control,b]])s.read(-37,-28,w,h,out,i%2!==0);
          for(let j=0;j<a.length;j++)if(!Object.is(a[j],b[j]))return {i,x:Math.floor(j/4)%w-37,y:Math.floor(j/4/w)-28,c:j%4,actual:a[j],expect:b[j]};
        }
        return null;
      },code);
      assert.deepEqual(diff,null);
    });
  }
  await t.test("solid ink over partial tiles matches the full compositing path",async()=>{
    const result=await app.evaluate(()=>{
      const Engine=TypeRBrushEngine,original=Engine.beginNative;
      let solid=0,large=0,components=0;
      Engine.beginNative=(mod,params)=>{
        const api=new WebAssembly.Instance(mod,{math:Math}).exports;
        return original(mod,params,{...api,
          brush_solid(...args){const p=api.brush_solid(...args);if(p)solid++;return p;},
          brush_paint(...args){large++;return api.brush_paint(...args);}
        });
      };
      try{
        const size=128,stride=65536,W=295,H=199,tiles=new Map();
        for(let top=0;top<H;top+=size)for(let left=0;left<W;left+=size){
          const width=Math.min(size,W-left),height=Math.min(size,H-top);
          const data=Uint8ClampedArray.from({length:width*height*4},(_,i)=>
            i%4===3&&(i&8)?0:(i*17+left*5+top*3+71)&255);
          tiles.set(top/size*stride+left/size,{data,width});
        }
        const sel={left:0,top:0,right:W,bottom:H};
        for(const antialias of [0,1])for(const opacity of [0,.5,.75,1]){
          const settings={size:83,hardness:.65,opacity,flow:.86,thickness:1,gap:.1,angle:0,angleBy:{},antialias};
          const s=Engine.begin({settings},{size:83,color:[47.5,65,194],seed:8126});
          const pt={tiles,blend:"normal",opacity};
          for(let i=0;i<18;i++)s.add(61+i*14,71+i*7,.86,200+i*5,.1);
          s.end();
          for(const [x,y,w,h] of [[0,0,W,H],[116,72,178,127],[255,109,3,43],[270,167,25,32]]){
            const a=s.composite(pt,x,y,new ImageData(w,h),size,stride);
            const b=s.composite({...pt,sel},x,y,new ImageData(w,h),size,stride);
            const i=a.data.findIndex((v,i)=>b.data[i]!==v);
            if(i!==-1)throw Error(JSON.stringify({antialias,opacity,x,y,i,a:a.data[i],b:b.data[i]}));
            components+=a.data.length;
          }
        }
        return {solid,large,components};
      }finally{Engine.beginNative=original;}
    });
    assert.equal(result.solid,32);
    assert.equal(result.large,32);
    assert.ok(result.components>2600000);
  });
  await t.test("only released buffers are reused",async()=>{
    const result=await app.evaluate(()=>{
      const begin=code=>{
        const {brush,options,points}=preparePen(code);
        const stroke=TypeRBrushEngine.begin(brush,options);
        for(const pos of points)stroke.add(...pos);
        stroke.end();
        return stroke;
      };
      const read=s=>s.read(-20,-20,125,124,new Float32Array(125*124*4));
      const first=begin(7),second=begin(35);
      const old=read(first),other=read(second);
      first.dispose();first.dispose();
      const last=begin(18);
      const ink=read(last);
      second.dispose();
      const copy=begin(35);
      const same=(a,b)=>a.every((v,i)=>Object.is(v,b[i]));
      let closed=false;
      try{read(first);}catch{closed=true;}
      const checks=[closed,same(other,read(copy)),!same(old,other),same(ink,read(last)),!same(ink,old)];
      copy.dispose();last.dispose();
      return checks;
    });
    assert.deepEqual(result,[true,true,true,true,true]);
  });
  assert.deepEqual(app.problems,[]);
});
