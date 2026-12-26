"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./lettering-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Harmonize Text Sizes and line breaking",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async src=>{
    const code=await(await fetch("harmonize.js")).text();
    const create=global=>Function("module","globalThis",code+"\nreturn module.exports;")({exports:{}},global);
    const raw=TypeRDesktop.lettering;
    const count=Array(6).fill(0);
    const checked={
      fit(op,...args){
        const result=raw.fit(op,...args);
        if(result===undefined)throw Error("Fitting operation not executed: "+op);
        count[op]++;
        return result;
      },
      shared(...args){
        const result=raw.shared(...args);
        if(args[4]?.length&&!result)throw Error("No shared bubble");
        if(result)count[5]++;
        return result;
      }
    };
    window.layoutTests={js:create({}),rust:create({TypeRDesktop:{lettering:checked}}),make:eval("("+src+")"),count};
  },make.toString());
  for(const n of [1,2,3,4,7,9,13,14,15,21,32,63,64,65,112,185])await t.test(n+" pieces",async()=>{
    assert.equal(await app.evaluate(n=>{
      const {js,rust,make}=layoutTests;
      const eq=(a,b,kind)=>{
        if(JSON.stringify(a)!==JSON.stringify(b))throw Error(kind+" "+JSON.stringify([a,b]).slice(0,320));
      };
      for(let j=0;j<20;j++){
        const {cx,cy,bubble,text,own,others,ends}=make(7894+j+100*n,n);
        const args=[bubble,cx,cy,own,j%3?others:[],j%4*3.1];
        const room=rust.roomAt(...args);
        eq(room,js.roomAt(...args),"room");
        const caps=ends.map((_,i)=>i%3?175:221);
        for(const k of [.1,.24,.63,1,1.46,2.1]){
          const best=js.bestAt(text,room,k);
          const m=1+(j%Math.min(n,14));
          eq(rust.bestAt(text,room,k),best,"bestAt");
          eq(rust.goesIn(text,k,caps),js.goesIn(text,k,caps),"goesIn");
          eq(rust.clearWith(text,room,k,ends),js.clearWith(text,room,k,ends),"clearWith");
          eq(rust.clearOn(text,room,k,m),js.clearOn(text,room,k,m),"clearOn");
          const args=[text,room,k,best.n||m,Math.max(0,best.clear*.8)];
          eq(rust.breaksFor(...args),js.breaksFor(...args),"line breaks");
        }
      }
      return true;
    },n,90000),true);
  });
  await t.test("Chapter sizes and exceptions",async()=>{
    const [a,b,count]=await app.evaluate(()=>{
      const {rust,js,make,count}=layoutTests;
      const chapter=core=>{
        const items=Array.from({length:140},(_,i)=>{
          const {cx,cy,text,bubble}=make(i+1992,4+i%9);
          const room=core.roomAt(bubble,cx,cy);
          const size=23+i%4;
          const fit=v=>core.bestAt(text,room,v/size).clear/v;
          return {id:i,page:i>>3,group:"Comic"+i%2,bubble:i>>1,size,pixels:size,step:1,fit};
        });
        const {sizes,bases,misfits}=core.sizesFor(items);
        return [[...sizes],[...bases],[...misfits]];
      };
      return [chapter(js),chapter(rust),count];
    },null,90000);
    assert.deepEqual(b,a);
    assert.ok(a[0].length>5);
    assert.ok(count.every(n=>n>0));
  });
  assert.deepEqual(app.problems,[]);
});
