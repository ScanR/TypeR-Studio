"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {write}=require("./vectors.cjs");
test("Clip Studio vector-only materials traverse the real database and browser worker",{skip:Number(process.versions.node.split(".")[0])<22},async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/csp-worker.js"),"utf8");
  fs.writeFileSync(path.join(dir,"csp-worker.js"),source.replace(
    "self.TypeRClipVectors = vectorReader(module);",
    "const render=vectorReader(module);self.TypeRClipVectors=(...args)=>{ const picture=render(...args);self.postMessage({type:'trace',state:picture?[picture.width,picture.height]:false});return picture; };"
  ));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const n of process.env.TYPER_LARGE_TESTS?[0,5]:[0]){
    const file=path.join(work.dir,"Ink"+n+".clip");
    fs.writeFileSync(file,write(path.join(work.dir,"v"+n+".db"),n));
    await app.pick(file);
    const [reference,rust]=await app.evaluate(async()=>{
      const bytes=await(await(await showOpenFilePicker())[0].getFile()).arrayBuffer();
      async function run(worker){
        const calls=[],images=[],skips=[];
        const start=performance.now();
        try{
          await new Promise((ok,no)=>{
            worker.onerror=e=>no(Error(e.message));
            worker.onmessage=({data})=>{
              if(data.type==="trace")calls.push(data.state);
              if(data.type==="material")images.push(data);
              if(data.type==="skipped")skips.push(data);
              if(data.type==="error")no(Error(data.detail));
              if(data.type==="done")ok();
            };
            worker.postMessage({id:1,op:"import",files:[{name:"Ink.clip",bytes}]});
          });
        }finally{worker.terminate();}
        const ms=performance.now()-start;
        const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b instanceof Blob?await b.arrayBuffer():b))].join(",");
        const rows=await Promise.all(images.map(async m=>[m.name,m.group,m.width,m.height,await hash(m.png),await hash(m.thumb)]));
        return {rows,skips,calls,ms};
      }
      return [await run(new Worker("csp-worker.js")),await run(TypeRDesktop.createMaterialWorker())];
    },null,80000);
    t.diagnostic(JSON.stringify({reference:reference.ms,rust:rust.ms,layers:rust.rows.length}));
    assert.deepEqual(reference.skips,[]);
    assert.deepEqual(rust.skips,[]);
    assert.equal(rust.calls.length,n||28);
    assert.ok(rust.calls.every(Boolean),JSON.stringify(rust.calls));
    assert.deepEqual(rust.rows,reference.rows);
  }
  assert.deepEqual(app.problems,[]);
});
test("Exact alpha and grayscale before the PNG encoder, including pen pressure and group unions",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const factory=String(require("./vectors.cjs").vectors);
  for(const stress of [0,process.env.TYPER_LARGE_TESTS?8:1]){
    const result=await app.evaluate(require("./vector-render.cjs"),{factory,compare:true,stress},80000);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.layers,stress||28);
    assert.ok(result.pixels>100000);
  }
  assert.deepEqual(app.problems,[]);
});
test("A pending vector PNG does not lend its pixels to the next import",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const factory=String(require("./vectors.cjs").vectors);
  const seen=await app.evaluate(async factory=>{
    const source=await (await fetch("csp-worker.js")).text();
    const reader=source.slice(source.indexOf("const vectorReader = "),source.indexOf("const materialImages = "));
    const module=await WebAssembly.compile(await __typerTestCall("raster",{}));
    let resume;
    const gate=new Promise(ok=>{resume=ok;});
    const views=[];
    function encode(api,out,w,h){
      const [start,size,,,thumb,n]=new Uint32Array(api.memory.buffer,out,6);
      const arrays=[new Uint8Array(api.memory.buffer,start,size),new Uint8Array(api.memory.buffer,thumb,n)];
      // Growing the same Wasm memory can replace its current ArrayBuffer.
      views.push(api.memory);
      const before=arrays.map(a=>a.slice());
      return gate.then(()=>{
        for(let i=0;i<2;i++){
          if(!arrays[i].length||arrays[i].some((v,j)=>v!==before[i][j]))throw Error("Pending image changed");
        }
        return [w,h];
      });
    }
    const render=new Function("module","materialPng",reader+"\nreturn vectorReader(module);")(module,encode);
    const {pages,styles,graphs}=new Function("return ("+factory+")")()({});
    const first=render(pages[0].lists,styles,graphs,true);
    const second=render(pages[3].lists,styles,graphs,true);
    resume();
    const [a,b]=await Promise.all([first.typerPacked,second.typerPacked]);
    if(a[0]===b[0]||a[0]!==first.width||b[1]!==second.height)throw Error("Invalid crop");
    const third=render(pages[1].lists,styles,graphs,true);
    await third.typerPacked;
    return [views[0]!==views[1],views[1]===views[2]];
  },factory);
  assert.deepEqual(seen,[true,true]);
  assert.deepEqual(app.problems,[]);
});
