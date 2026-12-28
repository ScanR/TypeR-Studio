"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {prepare}=require("./chapter.cjs");
const {layered,sample}=require("./psd-fixture.cjs");
const {makeSource}=require("./scan.cjs");
function makeGlobal(source,big,tag){
  const slot=big?8:4,at=34+slot;
  const parts=big?Number(source.readBigUInt64BE(at)):source.readUInt32BE(at);
  const section=source.subarray(at,at+slot+parts);
  const tagHeader=Buffer.from("8BIM"+tag),outer=Buffer.alloc(slot);
  const body=Buffer.concat([Buffer.alloc(slot+4),tagHeader,section,Buffer.alloc(section.length%4)]);
  if(big)outer.writeBigUInt64BE(BigInt(body.length));else outer.writeUInt32BE(body.length);
  return Buffer.concat([source.subarray(0,34),outer,body,Buffer.alloc(2)]);
}
test("A PSD in memory stays readable when a worker takes the pixels",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,lib=await TypeRPSD.library(),w=593,h=611;
    await D.rasterReady;
    const pixels=new ImageData(w,h);
    let s=1114;
    for(let i=0;i<pixels.data.length;i+=4){
      s=(Math.imul(s,1664525)+1013904223)>>>0;
      pixels.data[i]=s&255;pixels.data[i+1]=s>>>8&255;pixels.data[i+2]=s>>>16&255;
      pixels.data[i+3]=255;
    }
    const source=lib.writePsd({width:w,height:h,children:[{name:"Page",imageData:pixels}]},{generateThumbnail:false});
    const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data))).join();
    const original=await digest(source),expected=await digest(pixels.data);
    const send=Worker.prototype.postMessage;
    const transfers=[];
    try{
      Worker.prototype.postMessage=function(message,ports){
        const buffer=message?.type==="read"&&message.payload?.buffer;
        const tracked=buffer&&buffer.byteLength===source.byteLength;
        const result=send.apply(this,arguments);
        if(tracked)transfers.push({private:source!==buffer,detached:buffer.byteLength===0});
        return result;
      };
      for(let i=0;i<2;i++){
        const doc=await TypeRPSD.read(source,"page.psd");
        if(original!==await digest(source))throw Error("Modified original");
        const bitmap=doc.layers[0].bitmap||doc.layers[0].raw?.canvas;
        const data=bitmap.getContext("2d").getImageData(0,0,w,h).data;
        if(expected!==await digest(data))throw Error("Modified image");
      }
      return transfers;
    }finally{Worker.prototype.postMessage=send;}
  });
  assert.deepEqual(report,[{private:true,detached:true},{private:true,detached:true}]);
  assert.deepEqual(app.problems,[]);
});
test("Indexed editing of PSDs and PSBs",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const dir=path.join(work.dir,"layered");fs.mkdirSync(dir);
  await prepare(app,"rust",dir);
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop;
    window.describeSource=async model=>{
      const image=async canvas=>{
        if(!canvas)return null;
        const {width:w,height:h}=canvas;
        const pixels=canvas.getContext("2d").getImageData(0,0,w,h).data;
        const hash=await crypto.subtle.digest("SHA-256",pixels);
        return [w,h,[...new Uint8Array(hash)]];
      };
      return {width:model.width,height:model.height,resolution:model.resolution,notes:model.notes,
        layers:await Promise.all(model.layers.map(async l=>[l.kind,l.name,l.visible,l.left,l.top,
          l.params?.layerText?.textKey,await image(l.bitmap||l.raw?.canvas),await image(l.raw?.mask?.canvas)]))};
    };
    window.bracket=async(name)=>{
      const h=await benchDirectory.getFileHandle(name);
      const file=await h.getFile();
      const f=await TypeRDesktop.openSource(h);
      const plain=await TypeRPSD.read(await file.arrayBuffer(),name,file);
      const indexed=await TypeRPSD.readIndexed(f,name);
      if(!indexed)throw Error("No indexed document "+name+" "+file.size);
      return [await describeSource(plain),await describeSource(indexed)];
    };
    window.openIndexed=async(name)=>{
      const h=await benchDirectory.getFileHandle(name);
      const f=await TypeRDesktop.openSource(h);
      let bytes=0;
      const exposed=TypeRDesktop.psdIndex;
      TypeRDesktop.psdIndex=async source=>{
        const out=await exposed(source);
        bytes=out.buffer.byteLength;
        return out;
      };
      const fallback=TypeRDesktop.sourceBlob;
      const noCopy=()=>{throw Error("Unexpected complete source read");};
      TypeRDesktop.sourceBlob=noCopy;
      Object.defineProperty(f,"arrayBuffer",{configurable:true,value:noCopy});
      try{
        const doc=await PS.ops.openBlob(f,name,undefined,h);
        return {size:f.size,bytes,w:doc.width,h:doc.height,
          layers:doc.state.layers.map(l=>[l.name,l.kind,l.params?.layerText?.textKey])};
      }finally{TypeRDesktop.psdIndex=exposed;TypeRDesktop.sourceBlob=fallback;}
    };
  });
  const w=674,h=569;
  for(const depth of [8,16,32])for(const compression of [0,1,2,3])for(const big of [false,true]){
    const name="ink-"+depth+"-"+compression+(big?".psb":".psd");
    const global=big&&depth>8&&compression%2===0;
    await t.test(name+(global?" additional layers":""),async()=>{
      const spec={w,h,mode:3,depth,big,compression,flat:compression===1,mask:true,alpha:true};
      const bytes=layered(spec);
      fs.writeFileSync(path.join(dir,name),global?makeGlobal(bytes,big,"Lr"+depth):bytes);
      const [baseline,indexed]=await app.evaluate(name=>bracket(name),name);
      assert.deepEqual(indexed,baseline);
      assert.ok(indexed.layers.some(l=>l[0]==="raster"&&l[6]?.[0]===w));
      fs.unlinkSync(path.join(dir,name));
    });
  }
  for(const big of [true,false]){
    const name="gray"+(big?".psb":".psd");
    await t.test(name+" ZIP with transparency",async()=>{
      fs.writeFileSync(path.join(dir,name),layered({w:1313,h:824,mode:1,depth:8,big,compression:2,mask:true,alpha:true}));
      const [baseline,indexed]=await app.evaluate(name=>bracket(name),name);
      assert.deepEqual(indexed,baseline);
    });
  }
  for(const name of ["page.psd","page.psb"]){
    await t.test(name+" mixed text and graphics, save after a different file replaced the original",async()=>{
      await app.evaluate(makeSource,{name,w:1201,h:1549,n:6});
      const [baseline,indexed]=await app.evaluate(name=>bracket(name),name);
      assert.deepEqual(indexed,baseline);
      const live=await app.evaluate(name=>openIndexed(name),name);
      assert.ok(live.size>1048576&&live.bytes<live.size/3);
      assert.equal(live.layers.filter(l=>l[2]?.startsWith("Une page")).length,6);
      const first=path.join(dir,name),moved=first+".bak";
      fs.renameSync(first,moved);fs.writeFileSync(first,"nouveau fichier");
      const hashes=await app.evaluate(async name=>{
        const PS=TypeRPhotoshop;
        const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].join();
        const lib=await TypeRPSD.library();
        const channels=async bytes=>{
          const options={skipCompositeImageData:true,useRawData:true};
          const layer=lib.readPsd(new Uint8Array(bytes),options).children.find(l=>l.name==="Scan");
          return Promise.all(layer.rawData.channels.map(c=>hash(c.data)));
        };
        const before=await (await benchDirectory.getFileHandle(name+".bak")).getFile();
        const initial=await channels(await before.arrayBuffer());
        const a=await channels(await TypeRPSD.write(PS.app.doc,name));
        const again=await channels(await TypeRPSD.write(PS.app.doc,name));
        PS.ops.closeDoc(PS.app.doc);
        return [initial,a,again];
      },name);
      assert.ok(hashes[0].length>=3);
      assert.deepEqual(hashes[1],hashes[0]);
      assert.deepEqual(hashes[2],hashes[0]);
      assert.equal(fs.readFileSync(first,"utf8"),"nouveau fichier");
    });
  }
  if(process.platform!=="win32")await t.test("5 GiB composite tail never enters the WebView",async()=>{
    const name="large.psb",file=path.join(dir,name);
    fs.writeFileSync(file,layered({w,h,mode:3,big:true,compression:0,alpha:false}));
    fs.truncateSync(file,5*1024**3);
    const live=await app.evaluate(name=>openIndexed(name),name);
    assert.deepEqual([live.w,live.h,live.size],[w,h,5*1024**3]);
    assert.ok(live.bytes<4096);
    await app.evaluate(()=>TypeRPhotoshop.ops.closeDoc(TypeRPhotoshop.app.doc));
    fs.unlinkSync(file);
  });
  await t.test("Invalidated, disposed and out-of-bounds snapshots cannot be read",async()=>{
    const name="invalid.psd",file=path.join(dir,name);
    fs.writeFileSync(file,layered({w,h,mode:3,compression:0,alpha:false}));
    await app.evaluate(async name=>{
      const h=await benchDirectory.getFileHandle(name);
      window.pending=await TypeRDesktop.openSource(h);
      window.pinned=await TypeRDesktop.psdIndex(pending);
    },name);
    fs.writeFileSync(file,"now changed");
    const checks=await app.evaluate(async()=>{
      const fails=fn=>fn().then(()=>false,()=>true);
      const key=pinned.original.snapshot;
      const range=(start,end)=>__typerTestCall("decode/psd-range",{snapshot:key,start,end});
      const checks=[await fails(()=>TypeRDesktop.psdIndex(pending)),
        await fails(()=>range(8,7)),await fails(()=>range(1,2**32))];
      await __typerTestCall("decode/psd-release",{snapshot:key});
      checks.push(await fails(()=>range(0,2)));
      return checks;
    });
    assert.ok(checks.every(Boolean));
  });
  for(const depth of [8,16])for(const mode of [1,3])for(const big of [false,true])for(const pack of [false,true]){
    const name="flat"+[depth,mode,+pack].join("-")+(big?".psb":".psd");
    await t.test(name,async()=>{
      const file=path.join(dir,name);
      sample(file,{w:1237,h:897,mode,depth,pack,big});
      const [reference,found]=await app.evaluate(name=>bracket(name),name);
      assert.deepEqual(found,reference);
      fs.unlinkSync(file);
    });
  }
  await t.test("A flattened PSD reopens through the native composite decoder",async()=>{
    const name="flat.psd";
    sample(path.join(dir,name),{w,h,mode:3,depth:8});
    const result=await app.evaluate(async name=>{
      const h=await benchDirectory.getFileHandle(name);
      const f=await TypeRDesktop.openSource(h);
      const D=TypeRDesktop,reader=D.psdReader;
      let calls=0;
      try{
        D.psdReader=file=>{
          const connection=reader(file),draw=connection.composite;
          connection.composite=async(...args)=>{calls++;return draw(...args);};
          return connection;
        };
        const psd=await TypeRPSD.readIndexed(f,name);
        const doc=await TypeRPhotoshop.ops.readDetached(f,name);
        try{
          const direct=await describeSource(psd);
          // Simulate an older bridge. The worker must still be able to
          // decode the same original through its private message port.
          D.psdReader=file=>{
            const connection=reader(file);
            delete connection.composite;
            return connection;
          };
          const legacy=await describeSource(await TypeRPSD.readIndexed(f,name));
          return {direct,legacy,details:[calls,doc.width,doc.height,!!doc.state.layers[0]?.bitmap]};
        }finally{TypeRPhotoshop.ops.dropDetached(doc);}
      }finally{D.psdReader=reader;}
    },name);
    assert.deepEqual(result.details,[2,w,h,true]);
    assert.deepEqual(result.direct,result.legacy);
  });
  if(process.platform==="darwin")await t.test("The first PSD thumbnail matches the canvas, then yields to pixel edits",async()=>{
    const names=[];
    for(const [w,h,big,mode,pack] of [[1024,1536,false,3,false],[1575,1092,true,1,true],[1307,2187,false,3,true]]){
      const name="small-"+w+(big?".psb":".psd");
      sample(path.join(dir,name),{w,h,mode,pack,big});
      names.push(name);
    }
    const result=await app.evaluate(async names=>{
      const D=TypeRDesktop,PS=TypeRPhotoshop;
      let compared=0,staged=0,second=0,changed=0;
      for(const name of names){
        const src=await D.openSource(await benchDirectory.getFileHandle(name));
        for(const side of [20,28,44,56,132]){
          const psd=await TypeRPSD.readIndexed(src,name,side);
          const canvas=psd.layers[0].bitmap,ctx=canvas.getContext("2d");
          const long=Math.max(canvas.width,canvas.height),scale=side/long;
          const original=ctx.getImageData;
          let reads=0;
          ctx.getImageData=function(...args){reads++;return original.apply(this,args);};
          try{
            const draw=()=>{
              const thumb=PS.newCanvas(Math.max(1,Math.round(canvas.width*scale)),Math.max(1,Math.round(canvas.height*scale)));
              if(!D.layerThumb(thumb,canvas,0,0,long,side,null))throw Error("Missing thumbnail");
              return thumb.getContext("2d").getImageData(0,0,thumb.width,thumb.height).data;
            };
            const first=draw();
            if(!reads)staged++;
            const check=draw();
            second+=+(reads>0);
            if(!first.every((v,i)=>v===check[i]))throw Error("Thumbnail changed for "+name+" at "+side);
            compared+=first.length;
            ctx.fillStyle="#0013ff";
            ctx.fillRect(0,0,canvas.width,canvas.height);
            const edited=draw();
            if(first.some((v,i)=>v!==edited[i]))changed++;
          }finally{ctx.getImageData=original;canvas.width=0;}
        }
      }
      return {staged,compared,second,changed};
    },names,60000);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.staged,15);assert.equal(result.second,15);assert.equal(result.changed,15);
    assert.ok(result.compared>100000);
  });
  await t.test("Reload releases pinned originals and a pending exclusive save",async()=>{
    const file=path.join(dir,"uncommitted.psd");
    fs.writeFileSync(file,layered({w,h,compression:0,alpha:false}));
    const original=fs.readFileSync(file);
    const id=await app.evaluate(async()=>{
      const h=await benchDirectory.getFileHandle("uncommitted.psd");
      window.pin=await TypeRDesktop.psdIndex(await TypeRDesktop.openSource(h));
      window.pendingWriter=await h.createWritable({mode:"exclusive"});
      await pendingWriter.write("Unfinished changes");
      return pin.original.snapshot;
    });
    await app.reload();
    await prepare(app,"rust",dir);
    const ok=await app.evaluate(async snapshot=>{
      const denied=await __typerTestCall("decode/psd-range",{snapshot,start:0,end:1}).then(()=>false,()=>true);
      const h=await benchDirectory.getFileHandle("uncommitted.psd");
      const writer=await h.createWritable({mode:"exclusive"});
      await writer.abort();
      return denied;
    },id);
    assert.ok(ok);
    assert.ok(fs.readFileSync(file).equals(original));
  });
  assert.deepEqual(app.problems,[]);
});

test("The original PSD can supply a range larger than one native response",
  {skip:!process.env.TYPER_LARGE_TESTS},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"original.psb");
  sample(file,{w:4096,h:4097,mode:3,depth:8,big:true});
  const data=fs.readFileSync(file);
  const start=17,end=data.length-7;
  assert.ok(end-start>64*1024*1024);
  await app.pick(file);
  const got=await app.evaluate(async([start,end])=>{
    const D=TypeRDesktop,[handle]=await showOpenFilePicker();
    const source=await D.openSource(handle),pin=await D.psdIndex(source);
    if(!pin)throw Error("Not indexed");
    try{
      const {original}=pin;
      const reject=(x,y)=>original.slice(x,y).arrayBuffer().then(()=>"accepted",e=>e.name);
      const invalid=[await reject(4,3),await reject(0,source.size+1),await reject(-1,4)];
      const buffer=await original.slice(start,end).arrayBuffer();
      const sum=await crypto.subtle.digest("SHA-256",buffer);
      const hash=Array.from(new Uint8Array(sum),v=>v.toString(16).padStart(2,"0")).join("");
      return {hash,size:buffer.byteLength,invalid};
    }finally{pin.abort();}
  },[start,end],60000);
  assert.deepEqual(got,{hash:require("node:crypto").createHash("sha256").update(data.subarray(start,end)).digest("hex"),
    size:end-start,invalid:["DataError","DataError","DataError"]});
  assert.deepEqual(app.problems,[]);
});

test("The PSD worker can expand a packed snapshot without losing the last colour or alpha",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const dir=path.join(work.dir,"packed");fs.mkdirSync(dir);
  await prepare(app,"rust",dir);
  for(const name of ["gray.psd","tail.psd","tail.psb","alpha.psb","retry.psd","short.psb"]){
    await t.test(name,async()=>{
      const result=await app.evaluate(async name=>{
        const D=TypeRDesktop,lib=await TypeRPSD.library();
        await D.rasterReady;
        const w=1601,h=1235,psb=name.endsWith(".psb"),imageData=new ImageData(w,h);
        const pixels=new Uint32Array(imageData.data.buffer);
        for(let i=0;i<pixels.length;i++){
          const x=i%w,y=i/w|0,c=((x>>3)*137+(y>>2)*173)&255;
          pixels[i]=(name.startsWith("alpha")&&y%11>=6?0x82000000:0xff000000)|c*0x010101;
        }
        // The blue plane has the same encoded length as the first two
        // and differs only in the final literal, after every whole word.
        const tail=name.startsWith("tail");
        if(tail)pixels[pixels.length-1]^=0x10000;
        const bytes=lib.writePsd({width:w,height:h,children:[{name,imageData}]},{psb,generateThumbnail:false});
        const handle=await benchDirectory.getFileHandle(name,{create:true});
        const out=await handle.createWritable();await out.write(bytes);await out.close();
        const file=await D.openSource(handle),source=await D.psdIndex(file);
        if(!source)throw Error("Expected an indexed source");
        const {buffer,original}=source,slice=original.slice;
        const spans=[];
        original.slice=function(from,to){
          spans.push([from,to]);
          if(name.startsWith("retry"))throw Error("Interrupted range");
          if(name.startsWith("short"))return slice.call(this,from,to-1);
          return slice.call(this,from,to);
        };
        const reader=D.psdReader(original),worker=D.createPsdWorker();
        try{
          const answer=await new Promise((resolve,reject)=>{
            worker.onmessage=({data})=>{
              if(data.ready)worker.postMessage({id:1,type:"read",payload:{buffer,indexed:true,decoder:reader.port}},[buffer,reader.port]);
              if(data.id===1)data.error?reject(Error(data.error)):resolve(data);
            };
            worker.onerror=e=>reject(Error(e.message));
          });
          const layer=answer.result.children[0],channels=layer.typerSlices.channels;
          const sample=layer.imageData.data;
          const bad=sample.findIndex((value,k)=>value!==imageData.data[k]);
          const rgb=[0,1,2].map(id=>channels.find(c=>c.id===id)).map(c=>new Uint8Array(bytes,c.start,c.end-c.start));
          const different=rgb[0].findIndex((value,i)=>value!==rgb[2][i]);
          return {bad,count:sample.length,packed:answer.packedLayers||0,spans,
            equalLength:rgb.every(c=>c.length===rgb[0].length),last:different===rgb[0].length-1};
        }finally{reader.close();worker.terminate();source.abort();}
      },name,30000);
      assert.equal(result.count,1601*1235*4);
      assert.equal(result.bad,-1);
      assert.ok(result.equalLength);
      assert.equal(result.last,name.startsWith("tail"));
      assert.equal(result.spans.length,1);
      assert.equal(result.packed,/^(?:short|retry)/.test(name)?0:1);
    });
  }
  assert.deepEqual(app.problems,[]);
});
