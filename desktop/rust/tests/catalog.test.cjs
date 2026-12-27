"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {sut}=require("./catalog-fixture.cjs");
const workerTest=String.raw`
let tables=0,strokes=0;
self.addEventListener("message",event=>{
  if(event.data.op!=="inspect")return;
  try{
    const source=CSP.fileSource(new Uint8Array(event.data.file));
    const db=CSP.openDb(source);
    const all=db.rows("Brushes");
    const subset=db.rows("Brushes",["note","label","shade","MainId"]);
    const selected=db.rows("Variant",["BrushSize","VariantID"]);
    const catalog=CSP.readSut(new Uint8Array(event.data.file));
    const settings=catalog.brushes.map(b=>[b.name,b.settings,b.notes]);
    self.postMessage({type:"result",tables,strokes,all,subset,selected,settings});
  }catch(error){self.postMessage({type:"error",detail:String(error)});}
});
`;
test("Clip Studio brush catalogs load in the import worker",{skip:Number(process.versions.node.split(".")[0])<22},async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/csp-worker.js"),"utf8");
  fs.writeFileSync(path.join(dir,"csp-worker.js"),source.replace(
    "const result = api.catalog_read(page);","tables++;const result = api.catalog_read(page);"
  ).replace("Engine.beginNative?.(module, args, preview)","((value)=>{if(value)strokes++;return value;})(Engine.beginNative?.(module, args, preview))")+workerTest);
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const [size,encoding,n] of [[512,"UTF-8",18],[1024,"UTF-16be",11],[4096,"UTF-16le",12],[65536,"UTF-8",6]]){
    await t.test("SQLite pages of "+size+" bytes, "+encoding,async()=>{
      const file=path.join(work.dir,"Pinceaux-"+size+".sut");
      sut(file,{n,size,encoding,huge:size===4096});
      await app.pick(file);
      const {old,fast}=await app.evaluate(async()=>{
        const bytes=await (await (await showOpenFilePicker())[0].getFile()).arrayBuffer();
        const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data))).join();
        async function read(worker){
          const seen=[],skipped=[];
          let state;
          try{
            await new Promise((ok,no)=>{
              worker.onerror=e=>no(Error(e.message));
              worker.onmessage=({data})=>{
                if(data.type==="brush")seen.push(data);
                if(data.type==="skipped")skipped.push(data.detail);
                if(data.type==="error")no(Error(data.detail));
                if(data.type==="done")worker.postMessage({op:"inspect",file:bytes});
                if(data.type==="result"){state=data;ok();}
              };
              worker.postMessage({id:11,op:"import",files:[{name:"Pinceaux.sut",bytes}]});
            });
          }finally{worker.terminate();}
          const digests=[];
          for(const row of state.all){
            digests.push(await digest(row.payload));
            row.payload=row.payload.length;
          }
          const raw=async b=>{
            if(!b)return;
            const png=await new Blob([b]).arrayBuffer(),d=new DataView(png),idat=[];
            for(let i=8;i+12<=d.byteLength;){
              const size=d.getUint32(i);
              if(d.getUint32(i+4)===0x49444154)idat.push(new Uint8Array(png,i+8,size));
              i+=12+size;
            }
            const data=await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
            if(data.byteLength!==48*(216*4+1))throw Error("Invalid preview");
            return digest(data);
          };
          const marks=await Promise.all(seen.map(async b=>[b.name,b.size,b.notes,await raw(b.thumb)]));
          const hash=await digest(new TextEncoder().encode(JSON.stringify([state.all,digests,state.subset,state.selected,state.settings])));
          return {skipped,marks,hash,rows:state.all.length,brushes:state.selected.length,tables:state.tables,strokes:state.strokes};
        }
        return {old:await read(new Worker("csp-worker.js")),fast:await read(TypeRDesktop.createMaterialWorker())};
      },null,90000);
      assert.equal(old.tables,0);
      assert.equal(old.strokes,0);
      assert.equal(fast.tables,12);
      assert.equal(fast.strokes,n);
      assert.deepEqual(old.skipped,[]);
      assert.equal(old.rows,1317);
      assert.equal(old.marks.length,n);
      assert.ok(old.marks.every(b=>b[3]));
      assert.deepEqual({...fast,tables:0,strokes:0},old);
    });
  }
  assert.deepEqual(app.problems,[]);
});
