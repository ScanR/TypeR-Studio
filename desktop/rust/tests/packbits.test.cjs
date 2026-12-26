"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Native PSD and PSB compression vs the original writer, complete file comparison",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const init=await app.evaluate(async()=>{
    const prepare=async (worker,native)=>{
      let accelerated;
      await new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>{if(data.ready){accelerated=data.nativeCodec;resolve();}};
        worker.onerror=e=>reject(Error(e.message));
      });
      if(native&&!accelerated)throw Error("Writer integration did not load");
      return async payload=>{
        const transfers=[];
        if(native){
          const {psd,options}=payload,codec=TypeRDesktop.preparePsd(psd,options);
          if(codec){
            await codec.add(psd,transfers,-1);
            for(const [i,node] of psd.children.entries())await codec.add(node,transfers,i);
            await codec.finish();
          }
          window.packets=transfers.length;
        }
        return new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.result);
        worker.postMessage({id:1,type:"write",payload},transfers);
        });
      };
    };
    const [rust,regular]=await Promise.all([prepare(TypeRDesktop.createPsdWorker(),true),prepare(new Worker("psd-worker.js"))]);
    window.psdPair={rust,regular,count:()=>window.packets};
    return true;
  });
  assert.equal(init,true);
  for(const [kind,width,height,psb] of [
    ["strips",2048,136,false],["strips",2063,138,true],
    ["color",701,421,false],["color",513,526,true],["monochrome",509,519,false],
    ["translucent",829,321,false],["translucent",705,406,true],
    ["edge",551,486,true],["edge",540,499,false],["empty",908,290,false],
    ["specks",520,514,false],["masked",698,397,false],["2 rows",29996,10,false],
    ["gray",525,504,false],["small",3,2,true]
  ]){
    await t.test(kind+" "+width+" × "+height+(psb?" PSB":" PSD"),async()=>{
      const out=await app.evaluate(async([kind,w,h,big])=>{
        let seed=414;
        const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24);
        const pixels=new Uint8ClampedArray(4*w*h);
        for(let i=0,x=0;i<w*h;++i,x=i%w){
          const y=Math.floor(i/w),v=random();
          let r=v,g=random(),b=random(),a=255;
          if(kind==="monochrome"||kind==="gray"){r=g=b=v;}
          if(kind==="strips"||kind==="2 rows"){
            const length=[1,2,3,4,126,127,128,129,130,131,255,256,257,511,512][y%15];
            r=g=b=Math.floor(x/length)%256;
            if (x%787===32)b=111;
          }
          if(kind==="edge"&&(x<5||y<7||x>w-11||y>h-9))a=0;
          if(kind==="translucent")a=random();
          if(kind==="empty")a=r=g=b=0;
          if(kind==="specks"&&i%100003!==0)a=0;
          pixels.set([r,g,b,a],i*4);
        }
        const image=()=>({typerImage:true,width:w,height:h,data:pixels.slice()});
        const node={top:-12,left:104,name:kind,imageData:image()};
        if(kind==="masked")node.mask={top:0,left:1,imageData:image()};
        const model={width:w,height:h,colorMode:kind==="gray"?1:3,bitsPerChannel:8,
          children:[node,{top:5,left:7,name:"upper",imageData:image()}],imageData:image()};
        const payload={psd:model,options:{psb:big,trimImageData:true}};
        const a=await psdPair.regular(payload),b=await psdPair.rust(payload);
        const at=a.findIndex((v,i)=>b[i]!==v);
        return {count:psdPair.count(),a:a.length,b:b.length,at,expected:[...a.slice(at,at+12)],actual:[...b.slice(at,at+12)]};
      },[kind,width,height,psb]);
      assert.equal(out.count,({small:0,gray:0,edge:1,empty:1,specks:1,masked:2})[kind]??3,JSON.stringify(out));
      assert.ok(out.a===out.b&&out.at===-1,JSON.stringify(out));
    });
  }
});
