"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const path=require("node:path"),fs=require("node:fs");
const {launch,workspace}=require("./driver.cjs");
test("Streaming and atomic replacement",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"book.psb");
  fs.writeFileSync(file,"ABCDEFGHIJKLMNO");
  await app.pick(file);
  await app.evaluate(async()=>{window.book=await showSaveFilePicker();window.old=await book.getFile();});
  await t.test("FIFO without awaiting each operation, keep existing bytes, zero extension",async()=>{
    const result=await app.evaluate(async()=>{
      const out=await book.createWritable({keepExistingData:true});
      const parts=new Uint8Array([0,0,50,51,52,0]);
      await Promise.all([
        out.seek(2),out.write("1"),out.write(parts.subarray(2,5)),
        out.write({type:"write",position:9,data:new Blob(["x"])}),
        out.write({type:"truncate",size:12}),out.truncate(18),out.close()
      ]);
      const late=await out.write("must reject").then(()=>false,()=>true);
      return [await old.text(),await (await book.getFile()).text(),late];
    });
    assert.deepEqual(result,["ABCDEFGHIJKLMNO","AB1234GHIxKL"+"\0".repeat(6),true]);
  });
  await t.test("Worker transfer, mutation and structured cloning leave File snapshots immutable",async()=>{
    assert.deepEqual(await app.evaluate(async()=>{
      const f=await book.getFile(),copy=structuredClone(f);
      const a=await f.arrayBuffer();
      const b=await f.arrayBuffer();
      new Uint8Array(a).fill(0);
      const port=new MessageChannel();
      port.port1.postMessage(b,[b]);
      port.port1.close();port.port2.close();
      return [b.byteLength,await f.text(),await copy.text(),new TextDecoder().decode(await f.arrayBuffer())];
    }),[0,...Array(3).fill("AB1234GHIxKL"+"\0".repeat(6))]);
  });

  await t.test("A short transport packet cannot partially overwrite an existing page",async()=>{
    const initial=fs.readFileSync(file);
    const ok=await app.evaluate(async()=>{
      const {id,size}=await __typerTestCall("fs/begin",{key:book.key,keep:true});
      try{
        return await __typerTestCall("fs/write",{id,offset:1,expected:size,length:4},new Uint8Array([5,2]))
          .then(()=>false,e=>e.name==="DataError");
      }finally{await __typerTestCall("fs/abort",{id});}
    });
    assert.ok(ok);
    assert.deepEqual(fs.readFileSync(file),initial);
  });
  await t.test("Competing streams cannot silently overwrite one another",async()=>{
    const count=await app.evaluate(async()=>{
      const writers=await Promise.all([book.createWritable(),book.createWritable()]);
      await Promise.all(writers.map((w,i)=>w.write("revision "+i)));
      return (await Promise.allSettled(writers.map(w=>w.close()))).map(x=>x.status).sort();
    });
    assert.deepEqual(count,["fulfilled","rejected"]);
    assert.match(fs.readFileSync(file,"utf8"),/^revision [01]$/);
  });
  await t.test("An invalid operation or abort drops the temporary file",async()=>{
    const content=fs.readFileSync(file);
    const errors=await app.evaluate(async()=>{
      const into=await book.createWritable();await into.write(new Uint8Array(1024*1024));
      const error=await into.seek(-1).then(()=>false,e=>e.name);
      const stop=new AbortController();
      const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(1200000));}});
      const saving=stream.pipeTo(await book.createWritable(),{signal:stop.signal}).then(()=>false,e=>e.name);
      setTimeout(()=>stop.abort(),50);
      return [error,await saving];
    });
    assert.deepEqual(errors,["TypeError","AbortError"]);
    assert.deepEqual(fs.readFileSync(file),content);
    assert.deepEqual(fs.readdirSync(work.dir).filter(name=>name.startsWith(".typer-")),[]);
  });
  await t.test("Stream of 780 short chunks, flush before overwrite, data views",async()=>{
    const size=await app.evaluate(async()=>{
      const out=await book.createWritable();
      for(let i=0;i<780;i++){
        const part=new Uint8Array(5124).fill(i%251+1);
        await out.write(new DataView(part.buffer,2,5120));
      }
      await out.seek(5119);await out.write("end");await out.close();
      return (await book.getFile()).size;
    });
    const data=fs.readFileSync(file);
    assert.equal(size,780*5120);
    assert.equal(data.length,size);
    assert.equal(data.subarray(5119,5122).toString(),"end");
    assert.ok(data.every((byte,i)=>i>=5119&&i<=5121||byte===Math.floor(i/5120)%251+1));
  });
  await t.test("Losing a typed array mid-write cannot commit a partial document",async()=>{
    const initial=fs.readFileSync(file);
    const results=await app.evaluate(async()=>{
      const output=[];
      for(const kind of ["view","buffer","positioned"]){
        const buffer=new ArrayBuffer(16*1024*1024+57);
        const view=new Uint8Array(buffer);
        view.fill(71);
        const out=await book.createWritable({mode:"exclusive"});
        const data=kind==="buffer"?buffer:kind==="view"?view:{type:"write",position:12,data:view};
        const subarray=Uint8Array.prototype.subarray;
        let interrupted=false;
        try{
          Uint8Array.prototype.subarray=function(...args){
            const part=subarray.apply(this,args);
            if(!interrupted&&this.buffer===buffer){
              interrupted=true;
              queueMicrotask(()=>structuredClone(buffer,{transfer:[buffer]}));
            }
            return part;
          };
          try{
            await out.write(data);
            await out.close();
            output.push("committed");
          }catch(error){output.push(interrupted&&buffer.byteLength===0?error.name:"not interrupted");}
        }finally{
          Uint8Array.prototype.subarray=subarray;
          await out.abort().catch(()=>{});
        }
      }
      return output;
    },null,30000);
    assert.deepEqual(results,Array(3).fill("NotReadableError"));
    assert.deepEqual(fs.readFileSync(file),initial);
  });

  await t.test("A failed or short Blob read never commits a partial document",async()=>{
    const initial=fs.readFileSync(file);
    const results=await app.evaluate(async()=>{
      const results=[];
      for(const short of [true,false]){
        const bytes=new Uint8Array(16*1024*1024+57);
        const blob=new Blob([bytes]);
        blob.slice=(start,end)=>{
          if(!start)return Blob.prototype.slice.call(blob,start,end);
          if(short)return new Blob([]);
          throw new DOMException("Source disappeared","NotReadableError");
        };
        const out=await book.createWritable({mode:"exclusive"});
        const result=await out.write(blob).then(()=>"written",e=>e.name);
        results.push([result,await out.close().then(()=>"closed",()=>"aborted")]);
      }
      return results;
    },null,30000);
    assert.deepEqual(results,[["NotReadableError","aborted"],["NotReadableError","aborted"]]);
    assert.deepEqual(fs.readFileSync(file),initial);
    assert.deepEqual(fs.readdirSync(work.dir).filter(name=>name.startsWith(".typer-")),[]);
  });
  await t.test("A Blob can span several writes without detaching the caller's data",async()=>{
    const length=19*1024*1024+79;
    const state=await app.evaluate(async length=>{
      const bytes=new Uint8Array(length);
      for(let i=0;i<bytes.length;i++)bytes[i]=(i>>17)^i;
      const blob=new Blob([bytes]);
      const out=await book.createWritable({mode:"exclusive"});
      await out.write("8BPS");
      await out.write(blob);
      await out.write(bytes.subarray(32,32+524288));
      await out.close();
      return [bytes.length,blob.size,bytes[524289],(await book.getFile()).size];
    },length,30000);
    assert.deepEqual(state,[length,length,5,4+length+524288]);
    const data=fs.readFileSync(file);
    assert.equal(data.subarray(0,4).toString(),"8BPS");
    assert.ok(data.subarray(4,length+4).every((v,i)=>v===(((i>>17)^i)&255)));
    assert.ok(data.subarray(length+4).equals(data.subarray(36,36+524288)));
  });
  await t.test("Seek across a sparse PSB past the 32-bit boundary",{skip:process.platform==="win32"},async()=>{
    const offset=5*1024**3+123;
    await app.evaluate(async pos=>{
      const w=await book.createWritable();
      await w.write("8BPS");await w.seek(pos);await w.write("DATA");await w.close();
    },offset);
    assert.equal(fs.statSync(file).size,offset+4);
    const fd=fs.openSync(file,"r");
    try{
      const data=Buffer.alloc(10);
      assert.equal(fs.readSync(fd,data,0,data.length,offset-6),10);
      assert.equal(data.toString(),"\0".repeat(6)+"DATA");
    }finally{fs.closeSync(fd);}
  });
  assert.deepEqual(app.problems,[]);
});
