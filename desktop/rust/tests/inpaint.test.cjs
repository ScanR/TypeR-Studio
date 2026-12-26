"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Content-aware fill compares every channel against the reference worker",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    const worker=new Worker("inpaint.js");
    await new Promise((ok,no)=>{worker.onmessage=({data})=>data.ready&&ok();worker.onerror=e=>no(Error(e.message));});
    let id=0;
    window.reference=(payload,options)=>new Promise((resolve,reject)=>{
      worker.onmessage=({data})=>{
        if(data.error)reject(Error(data.error));
        else if(data.result)resolve(data.result);
      };
      worker.postMessage({id:++id,payload,options});
    });
    window.fillCase=async({width:w,height:h,k,mirror,adapt,seed=1337,tone=false})=>{
      const n=w*h,data=new Uint8ClampedArray(n*4),mask=new Uint8Array(n),source=new Uint8Array(n);
      const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x,b=(x%7===y%11?0:((x^y)%51)*5);
        let r=(b+x)%256,g=(b+y+3)%256,blue=(x*y*7)%256,a=255;
        const hole=x>0.33*w&&x<0.7*w&&y>0.26*h&&y<0.73*h;
        let inside=hole,known=true;
        switch(k){
          case "speckles":inside=rand()%15===0;known=rand()>18;break;
          case "texture":r=rand();g=rand();blue=rand();break;
          case "alpha":a=rand()>241?104:rand()>209?129:255;break;
          case "edge":inside=y<0.52*h&&x<0.42*w;break;
          case "empty":inside=false;break;
          case "all":inside=true;break;
          case "diffuse":known=false;break;
          case "restricted":known=x<0.25*w&&y<0.26*h;break;
          case "dots":inside=(x-w/2)**2+(y-h/2)**2<(0.2*Math.min(w,h))**2;
            r=g=blue=(x%3===0&&y%3===0)||((x+y)%11===0&&x%3===1)?0:255;break;
          case "line":inside=Math.abs(x-w/2)<h*.23&&Math.abs(y-h/2)<h*.25;
            r=g=blue=Math.abs(x*0.7-y+4)<1.9?12:220+rand()%25;break;
          case "single":inside=i===Math.floor(n/2);break;
        }
        mask[i]=inside?255:0;source[i]=known?1:0;
        data.set([r,g,blue,a],4*i);
      }
      const payload={width:w,height:h,data,mask,source},options={mirror,adapt,tone};
      let progress=[];
      const t0=performance.now();
      const actual=await TypeRDesktop.inpaint(payload,options,value=>progress.push(value));
      const t1=performance.now();
      const expected=await reference(payload,options);
      const t2=performance.now();
      if(!actual)throw Error("No native result");
      const at=expected.findIndex((v,i)=>actual[i]!==v);
      return {at,wrong:expected.reduce((n,v,i)=>n+(v!==actual[i]),0),
        actual:[...actual.slice(at,at+8)],expected:[...expected.slice(at,at+8)],progress,nativeMs:t1-t0,workerMs:t2-t1};
    };
  });
  const fixtures=[
    ["empty",73,81],["all",16,33],["single",1,1],["single",1,37],["single",27,1],["single",3,3],
    ["edge",43,29],["alpha",51,49],["diffuse",89,66],["restricted",17,23],["texture",34,27],
    ["speckles",48,41],["single",56,47],["line",56,37],["dots",49,42],
    ["edge",68,65],["texture",81,91],["line",102,95],["alpha",71,65],
    ["texture",121,137],["dots",187,214],["line",191,183],["alpha",206,239],
  ];
  for (const [i,[k,width,height]] of fixtures.entries()){
    const opts={k,width,height,mirror:!!(i%2),adapt:i%3!==0};
    await t.test(JSON.stringify(opts),async()=>{
      const diff=await app.evaluate(opts=>fillCase(opts),opts,120000);
      if(process.env.VERBOSE)console.log(opts.k,width,height,diff.nativeMs,diff.workerMs);
      assert.equal(diff.at,-1,JSON.stringify(diff));
      assert.ok(diff.progress.every((v,i,p)=>v>0&&v<=1&&(!i||v>=p[i-1])));
    });
  }
});
