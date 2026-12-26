"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {clip}=require("./clip-fixture.cjs");
const cases=[
  {w:259,h:261},{w:513,h:1,colors:1},{w:1,h:517,colors:0},{w:1021,h:517,init:true},
  {w:287,h:519,colors:1,bits:true,render:true},{w:3,h:2,bits:true,colors:0},
  {w:153,h:199,empty:true,init:true,colors:1},{w:513,h:518,empty:true,colors:0},
  {w:513,h:518,render:true,colors:1},{w:333,h:321,invalid:true},
];
const supportsSqlite=Number(process.versions.node.split(".")[0])>=22;
test("Clip Studio materials in the library worker",{skip:!supportsSqlite&&"requires Node with node:sqlite"},async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  // Observe accelerated loads and errors, while letting the worker actually
  // produce the full-size PNG and thumbnail, exactly as for an import.
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/csp-worker.js"),"utf8");
  fs.writeFileSync(path.join(dir,"csp-worker.js"),source.replace(
    "self.TypeRMaterial = materialReader(message.payload);",
    "const decode=materialReader(message.payload);self.TypeRMaterial=(...args)=>{ const value=decode(...args);self.postMessage({type:'decoded',state:value===undefined?'fallback':value===null?'empty':'ok'});return value;};"
  ));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"Nuages.clip");
  fs.writeFileSync(file,clip(path.join(work.dir,"library.db"),cases));
  await app.pick(file);
  const result=await app.evaluate(async()=>{
    const bytes=await (await (await showOpenFilePicker())[0].getFile()).arrayBuffer();
    const read=async worker=>{
      const pictures=[],calls=[],skipped=[];
      await new Promise((ok,no)=>{
        worker.onerror=e=>no(Error(e.message));
        worker.onmessage=({data})=>{
          if(data.type==="material")pictures.push(data);
          if(data.type==="skipped")skipped.push(data.count);
          if(data.type==="done")ok();
          if(data.type==="decoded")calls.push(data.state);
          if(data.type==="error")no(Error(data.detail));
        };
        worker.postMessage({id:1,op:"import",files:[{name:"Nuages.clip",bytes}]});
      });
      worker.terminate();
      const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b instanceof Blob?await b.arrayBuffer():b))].join(",");
      const rows=await Promise.all(pictures.map(async m=>[m.name,m.group,m.width,m.height,m.tiling,await hash(m.png),await hash(m.thumb)]));
      return {rows,skipped,calls};
    };
    return [await read(new Worker("csp-worker.js")),await read(TypeRDesktop.createMaterialWorker())];
  });
  const [reference,rust]=result;
  assert.equal(reference.rows.length,8);
  assert.deepEqual(reference.skipped,[2]);
  assert.deepEqual(rust.calls,[...cases].reverse().map(c=>c.invalid?"fallback":c.empty&&!c.init?"empty":"ok"));
  assert.deepEqual(rust.rows,reference.rows);
  assert.deepEqual(rust.skipped,reference.skipped);
  assert.deepEqual(app.problems,[]);
});
