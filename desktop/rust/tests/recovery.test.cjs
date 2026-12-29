"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {createSession,flushSession,inspectSession}=require("./session-fixture.cjs");
const entries=(root,extension)=>fs.readdirSync(root).filter(name=>name.endsWith(extension)).sort();
const dataSize=(root,keys)=>keys.reduce((total,k)=>total+fs.statSync(path.join(root,k)).size,0);

function verifyStore(root,keys){
  // Read the on-disk format independently of the Rust implementation.
  const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
  for(const name of entries(root,".page")){
    const record=fs.readFileSync(path.join(root,name));
    assert.equal(record.subarray(0,8).toString(),"TypeR.P1");
    assert.equal(hash(record.subarray(0,-32)),record.subarray(-32).toString("hex"));
  }
  for(const key of keys){
    const block=fs.readFileSync(path.join(root,key));
    const mode=block[0],length=block.readUInt32LE(1);
    assert.ok(mode<4&&length>0&&length<=8*1024*1024);
    const stored=block.subarray(5);
    let bytes=mode&2?require("node:zlib").inflateRawSync(stored,{maxOutputLength:length}):stored;
    if(mode&1){
      assert.equal(bytes.length*4,length);
      const rgba=Buffer.alloc(length,255);
      for(let i=0;i<bytes.length;i++)rgba[i*4]=rgba[i*4+1]=rgba[i*4+2]=bytes[i];
      bytes=rgba;
    }
    assert.equal(bytes.length,length);
    assert.equal(hash(bytes)+".bin",key);
  }
}

const stop=async app=>{
  if(!app.child.kill("SIGKILL"))throw Error("Unable to simulate an interrupted application");
  await app.stopped;
};
test("Autosave preserves pixels, graph identity, external assets and undo steps",async t=>{
  const work=workspace(),root=path.join(work.profile,"Recovery-v1");
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const fixture=process.env.TYPER_LARGE_TESTS?{w:1800,h:2400}:{w:644,h:1089};
  const seed=await app.evaluate("(async()=>{("+createSession+")("+JSON.stringify(fixture)+");return ("+flushSession+")();})()",null,120000);
  t.diagnostic(JSON.stringify(seed));
  const baseline=await app.evaluate(inspectSession);
  assert.ok(baseline.shared&&baseline.dirty&&baseline.paint===64);
  assert.equal(entries(root,".page").length,1);
  const keys=entries(root,".bin");
  assert.ok(keys.length>=5);
  verifyStore(root,keys);
  assert.ok(dataSize(root,keys)<fixture.w*fixture.h*5);
  const firstTimes=keys.map(k=>fs.statSync(path.join(root,k),{bigint:true}).mtimeNs);
  await t.test("Layer edits only replace the page record",async()=>{
    await app.evaluate(()=>{
      TypeRPhotoshop.ops.newLayer("Unpublished");
      TypeRSession.flush();
    });
    await app.waitForFunction(()=>TypeRSession.isKept(TypeRPhotoshop.app.doc));
    assert.deepEqual(entries(root,".bin"),keys);
    assert.deepEqual(firstTimes,keys.map(k=>fs.statSync(path.join(root,k),{bigint:true}).mtimeNs));
    await app.evaluate(()=>{TypeRPhotoshop.ops.undo();TypeRSession.flush();});
    await app.waitForFunction(()=>TypeRSession.isKept(TypeRPhotoshop.app.doc));
    baseline.length++;
  });
  await t.test("Abrupt exit, then a different process and no recovery worker",async()=>{
    await stop(app);
    app=await launch({...work,timeoutMs:60000});
    assert.deepEqual(await app.evaluate(inspectSession),baseline);
    assert.deepEqual(await app.evaluate(()=>{
      const {app,ops}=TypeRPhotoshop;
      const before=app.doc.historyIndex;
      ops.redo();
      const last=app.doc.state.layers.at(-1).name;
      ops.undo();
      return [last,before===app.doc.historyIndex];
    }),["Unpublished",true]);
  });
  await t.test("Shared and sliced typed arrays, large files and cyclic graphs",async()=>{
    await app.evaluate(()=>{
      const PS=TypeRPhotoshop,doc=PS.app.doc;
      const b=new Float64Array([Math.PI,-0,NaN,Infinity,-Infinity,6]);
      const shared={all:b,slice:b.subarray(2),bytes:new DataView(b.buffer,8,24)};
      const refs=new Map([[shared,new Set([shared,"oui"])]]);
      shared.refs=refs;
      const sparse=[];sparse[3]=undefined;sparse[5]=12n;sparse.length=11;
      const hidden=JSON.parse('{"__proto__":{"sample":4},"constructor":"Glyph"}');
      hidden.undef=undefined;
      const array=new Uint8Array(8*1024*1024+15).fill(117);
      const views={
        raw:array.buffer,small:array.subarray(73,134),large:array.subarray(16,202537),
        mixed:new DataView(array.buffer,319,91701),words:new Int32Array(array.buffer,8,32768)
      };
      const file=new File([array],"Æther 漫画.bin",{type:"application/octet-stream",lastModified:1729383});
      const canvas=PS.newCanvas(299,102);
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      const image=ctx.createImageData(299,102);
      for(let i=0;i<image.data.length;i+=4)image.data.set([171,62,233,i/4%256],i);
      ctx.putImageData(image,0,0);
      const props={shared,refs,sparse,file,date:new Date(18654),regex:/^[abc]/gi,
        invalidDate:new Date(NaN),canvas,a:array,b:array,pixels:image.data,img:image,views,hidden};
      const layer=PS.newRaster("Identity",{bitmap:canvas,fixture:props});
      PS.commitEdit(doc,"Identity",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
      TypeRSession.flush();
    });
    await app.waitForFunction(()=>TypeRSession.isKept(TypeRPhotoshop.app.doc),null,{timeout:30000});
    const check=async()=>{
      const layer=TypeRPhotoshop.app.doc.state.layers.at(-1);
      const v=layer.fixture,b=v.shared.all;
      const raw=new Uint8Array(await v.file.arrayBuffer());
      const pix=layer.bitmap.getContext("2d").getImageData(0,0,299,102).data;
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",pix)));
      return {valid:[
        v.shared.refs===v.refs,v.refs.get(v.shared).has(v.shared),v.refs.get(v.shared).has("oui"),
        b.buffer===v.shared.slice.buffer,b.buffer===v.shared.bytes.buffer,
        b[0]===Math.PI,Object.is(b[1],-0),Number.isNaN(v.shared.slice[0]),b[3]===Infinity,b[4]===-Infinity,
        v.shared.bytes.byteOffset===8,v.shared.bytes.byteLength===24,
        v.a===v.b,v.a.length===raw.length,v.a.every((x,i)=>x===raw[i]&&x===117),
        v.file.name==="Æther 漫画.bin",v.file.lastModified===1729383,v.file.type==="application/octet-stream",
        v.sparse.length===11,!(9 in v.sparse),!(2 in v.sparse),3 in v.sparse,v.sparse[5]===12n,
        Object.hasOwn(v.hidden,"__proto__"),v.hidden.__proto__.sample===4,v.hidden.sample===undefined,
        v.hidden.constructor==="Glyph",Object.hasOwn(v.hidden,"undef"),
        v.views.raw===v.a.buffer,v.views.large.buffer===v.views.small.buffer,v.views.large.buffer===v.views.raw,
        v.views.large.byteOffset===16,v.views.large.byteLength===202521,
        v.views.words instanceof Int32Array,v.views.words.buffer===v.views.raw,
        v.views.mixed instanceof DataView,v.views.mixed.byteOffset===319,v.views.mixed.byteLength===91701,
        v.views.mixed.buffer===v.views.raw,v.pixels===v.img.data,v.date.getTime()===18654,Number.isNaN(v.invalidDate.getTime()),
        v.regex.source==="^[abc]"&&v.regex.flags==="gi",v.canvas===layer.bitmap,v.img instanceof ImageData&&v.img.data[2]===233
      ],hash};
    };
    const expected=await app.evaluate(check);
    assert.ok(expected.valid.every(Boolean),JSON.stringify(expected.valid));
    await app.reload();
    assert.deepEqual(await app.evaluate(check),expected);
  });
  await t.test("Shared pages are retained until their final close",async()=>{
    await app.evaluate(()=>{
      const {app,ops}=TypeRPhotoshop,doc=app.doc;
      const other=ops.addDoc({name:"Page 2",path:"new://2",width:doc.width,height:doc.height,
          resolution:doc.resolution,layers:doc.state.layers});
      ops.newLayer("Second edit");
      TypeRSession.flush();
    });
    await app.waitForFunction(()=>TypeRPhotoshop.app.docs.every(d=>TypeRSession.isKept(d)));
    assert.equal(entries(root,".page").length,2);
    await app.evaluate(()=>{
      const {app,ops}=TypeRPhotoshop;
      ops.closeDoc(app.docs.find(d=>d.name!=="Page 2"));
      return TypeRSession.flush();
    });
    await tWait(()=>entries(root,".page").length===1);
    await app.reload();
    assert.deepEqual(await app.evaluate(()=>{
      const {app}=TypeRPhotoshop;
      return [app.docs.length,app.doc.name,app.doc.state.layers.at(-2).fixture?.file.size];
    }),[1,"Page 2",8*1024*1024+15]);
    await app.evaluate(()=>{TypeRPhotoshop.ops.closeDoc(TypeRPhotoshop.app.doc);TypeRSession.flush();});
    await tWait(()=>entries(root,".page").length===0&&entries(root,".bin").length===0);
  });
  assert.deepEqual(app.problems,[]);
});
async function tWait(predicate){
  const end=Date.now()+15000;
  while(!predicate()){
    if(Date.now()>end)throw Error("No saved revision");
    await new Promise(resolve=>setTimeout(resolve,30));
  }
}
test("One InDesign package across tabs, replacement while autosave is busy and immediate quit",async t=>{
  const work=workspace(),root=path.join(work.profile,"Recovery-v1");
  let app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const expected=await app.evaluate(async()=>{
    const PS=TypeRPhotoshop,{ops}=PS;
    const pkg={id:"source.idml#story",name:"story.idml",format:"idml",saves:0,files:{
      "designmap.xml":new TextEncoder().encode("<Document/>"),
      "Stories/Story_45.xml":new Uint8Array(643742).fill(17),
      "Links/picture.png":new Uint8Array(67180).fill(68),
    }};
    const docs=[];
    for(const name of ["Page 1","Page 2","Page 3"]){
      const doc=ops.newDocument({name,width:111,height:222,resolution:72});
      doc.idml={pkg,name};
      docs.push(doc);
    }
    const first=TypeRSession.flush();
    const newer={...pkg.files,"Stories/Story_45.xml":new Uint8Array(116785).fill(77)};
    pkg.files=newer;pkg.saves=1;
    ops.newLayer("A new edit");
    await Promise.all([first,TypeRSession.flush()]);
    return docs.map(doc=>[doc.name,TypeRSession.isKept(doc)]);
  });
  assert.deepEqual(expected,[["Page 1",true],["Page 2",true],["Page 3",true]]);
  assert.equal(entries(root,".page").length,3);
  assert.equal(entries(root,".bin").length,3);
  const check=async()=>{
    const {app}=TypeRPhotoshop;
    const pkg=app.doc.idml.pkg,story=pkg.files["Stories/Story_45.xml"];
    return [app.docs.map(d=>d.name),app.docs.every(d=>d.idml.pkg===pkg),pkg.saves,
      story instanceof Uint8Array,story.length,story[8],app.doc.name,app.doc.state.layers.at(-1).name];
  };
  await app.reload();
  assert.deepEqual(await app.evaluate(check),[["Page 1","Page 2","Page 3"],true,1,true,116785,77,"Page 3","A new edit"]);
  await app.evaluate(()=>{const {app,ops}=TypeRPhotoshop;ops.closeDoc(app.docs[0]);});
  const result=app.waitEvent("close-result");
  app.send({cmd:"close"});
  // Moving the current tab left is itself unsaved until the reindex is committed.
  if(!await result){
    await app.waitForFunction(()=>TypeRPhotoshop.app.docs.every(d=>TypeRSession.isKept(d)));
    const second=app.waitEvent("close-result");app.send({cmd:"close"});
    assert.equal(await second,true);
  }
  await app.stopped;
  app=await launch(work);
  assert.deepEqual(await app.evaluate(check),[["Page 2","Page 3"],true,1,true,116785,77,"Page 3","A new edit"]);
  assert.equal(entries(root,".page").length,2);
  assert.deepEqual(app.problems,[]);
});
test("The last page cannot close over a new edit while the flush is pending",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(async()=>{
    const PS=TypeRPhotoshop;
    PS.ops.newDocument({name:"A",width:123,height:234,resolution:72});
    PS.ops.newLayer("A");
    await TypeRSession.flush();
    const real=TypeRSession.flush;
    TypeRSession.flush=async()=>{
      await real();
      return window.hold||(window.hold=new Promise(resolve=>{window.doneSaving=resolve;}));
    };
  });
  const result=app.waitEvent("close-result");
  app.send({cmd:"close"});
  await app.waitForFunction(()=>window.doneSaving);
  await app.evaluate(()=>{
    TypeRPhotoshop.ops.newLayer("Last");
    window.doneSaving();
  });
  assert.equal(await result,false);
  assert.equal(await app.evaluate(()=>TypeRPhotoshop.app.doc.state.layers.at(-1).name),"Last");
  assert.deepEqual(app.problems,[]);
});

test("Recovery owns the bytes it restores and never detaches a live selection",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1;
    const uid="page-bytes",keep={uid},w=1417,h=1517;
    const width=196609,large=8*1024*1024+57;
    const single=Uint16Array.from({length:width},(_,i)=>i*331+9);
    const copy=single.slice();
    const parts=Uint8Array.from({length:large},(_,i)=>(i*31)^(i>>12));
    const blob=new File([parts],"Folio.dat",{type:"application/octet-stream",lastModified:200});
    const canvas=TypeRPhotoshop.newCanvas(w,h),ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.fillStyle="#4898d1";ctx.fillRect(0,0,w,h);
    ctx.fillStyle="#118530";ctx.fillRect(0,h-2,w,2);
    const record={uid,name:"Folio",at:0,single,copy,parts,blob};
    record.link=record;
    const used=new Map([[1,canvas],[2,new DataView(copy.buffer,6,copy.byteLength-10)]]);
    if(!await store.save(record,used,null,keep,()=>true))throw Error("Save failed");
    const refs={uid,rev:keep.revision};
    const restore=async()=>{
      const next={uid},doc=await store.load(refs,next,new Map());
      const image=await store.loadPixels(next.pixels.get(1));
      const data=await store.loadPixels(next.pixels.get(2));
      const c=image.getContext("2d");
      const top=c.getImageData(28,0,1,1).data;
      const last=c.getImageData(w-1,h-1,1,1).data;
      image.width=0;
      const file=new Uint8Array(await doc.blob.arrayBuffer());
      if(data.byteLength!==width*2-10||doc.single.length!==width||doc.parts.length!==large||
         doc.link!==doc||doc.single.buffer===doc.copy.buffer||doc.blob.lastModified!==200||
         data.getUint16(0,true)!==copy[3]||file.length!==large||
         doc.single.some((x,i)=>x!==single[i]||x!==doc.copy[i])||doc.parts.some((x,i)=>x!==parts[i]||x!==file[i])||
         top[0]!==72||top[1]!==152||top[2]!==209||top[3]!==255||
         last[0]!==17||last[1]!==133||last[2]!==48||last[3]!==255)throw Error("Damaged recovered page");
      data.setUint8(0,19);doc.single[0]++;doc.parts[large-1]^=32;
      return [doc.single[0],doc.copy[0],data.byteLength,file.length];
    };
    const a=await restore(),b=await restore();
    await store.forget(keep);
    return {a,b,original:[single.byteLength,copy.byteLength,parts.byteLength,single[0],copy[0]]};
  },null,60000);
  assert.deepEqual(report.original,[393218,393218,8388665,9,9]);
  assert.deepEqual(report.a,[10,9,393208,8388665]);
  assert.deepEqual(report.b,report.a);
  assert.deepEqual(app.problems,[]);
});

test("Recovery waits for a failed group and keeps its last complete page",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1,uid="files-staged",keep={uid};
    const save=(data,files=null)=>store.save({uid,name:"Staged",at:0,...data},new Map(),files,keep,()=>true);
    const read=()=>store.load({uid,rev:keep.revision},{uid},new Map());
    await save({version:1});
    const old=keep.revision;
    let active=0,peak=0,failed=true,together=false;
    const pending=new Set(),done=[];
    const file=i=>{
      const size=i===3?8*1024*1024+57:8123+i;
      const data=new Uint8Array(size).fill(i+1);
      const asset=new File([data],i+".tif",{type:"image/tiff",lastModified:i+77});
      asset.slice=(start,end)=>{
        const part=Blob.prototype.slice.call(asset,start,end);
        return {async arrayBuffer(){
          peak=Math.max(peak,++active);
          pending.add(i);
          if(pending.has(3)&&pending.size>1)together=true;
          try{
            if(i===1&&failed){await Promise.resolve();throw Error("Read interrupted");}
            if(i===0)await new Promise(r=>setTimeout(r,24));
            return await part.arrayBuffer();
          }finally{active--;pending.delete(i);done.push(i);}
        }};
      };
      return asset;
    };
    const assets=Array.from({length:7},(_,i)=>file(i));
    const page={version:2,assets,alias:assets[2],idml:{pkg:{}},package:"book"};
    let reason="";
    try{await save(page);}catch(error){reason=error.message;}
    const rejected=[reason,keep.revision===old,active,done.slice().sort(),(await read()).version];
    failed=false;
    const chapter={parts:[file(5),file(6),file(2)]};
    if(!await save(page,chapter))throw Error("Retry failed");
    const result=await read();
    if(result.version!==2||result.assets.length!==7||result.alias!==result.assets[2])throw Error("Bad references");
    const verify=async(item,i)=>{
      const bytes=new Uint8Array(await item.arrayBuffer());
      if(bytes.length!==assets[i].size||item.name!==assets[i].name||item.lastModified!==i+77||
         bytes.some(v=>v!==i+1))throw Error("Wrong asset "+i);
    };
    for(let i=0;i<assets.length;i++)await verify(result.assets[i],i);
    for(const [i,n]of [5,6,2].entries())await verify(result.idml.pkg.files.parts[i],n);
    await store.forget(keep);
    return {rejected,peak,together,active};
  },null,30000);
  assert.deepEqual(report,{rejected:["Read interrupted",true,0,[0,1,2],1],peak:3,together:false,active:0});
  assert.deepEqual(app.problems,[]);
});

test("A truncated recovery record cannot supersede the last readable revision",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1,uid="recovery-cut",keep={uid};
    const save=version=>store.save({uid,name:"Proof",at:0,version},new Map(),null,keep,()=>true);
    const read=()=>store.load({uid,rev:keep.revision},{uid},new Map());
    const {epoch}=await store.opened;
    await save(1);
    // Keep a valid envelope and send an incomplete graph. A new checksum
    // computed by the host would otherwise cover the truncated data.
    const head=new TextEncoder().encode(JSON.stringify({uid,name:"Proof",at:1,blocks:[],rev:""}));
    const page=new Uint8Array(4+head.length+7);
    new DataView(page.buffer).setUint32(0,head.length,true);
    page.set(head,4);
    page.set([4,0,0,0,91,49,44],4+head.length);
    const reason=await __typerTestCall("recovery/commit",{
      epoch,uid,rev:keep.revision,length:page.length+1
    },page).then(()=>"accepted",e=>e.name);
    if(reason!=="DataError")return {reason};
    const old=(await read()).version;
    await save(2);
    const current=(await read()).version;
    await store.forget(keep);
    return {reason,old,current};
  });
  assert.deepEqual(report,{reason:"DataError",old:1,current:2});
  assert.deepEqual(app.problems,[]);
});

test("Recovery tracks in-place edits to a full view, including its last bytes",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1,uid="edited-views",keep={uid};
    const mask=new Uint8Array(512*1024+3),alias=new DataView(mask.buffer);
    const pixels=new ImageData(199,131);
    const values=new Float64Array(10003);
    const raw=new Uint32Array(values.buffer);
    const record={uid,name:"Selection",at:0,mask,selection:mask,pixels,values};
    const save=async()=>{
      if(!await store.save(record,new Map(),null,keep,()=>true))throw Error("Save failed");
    };
    const load=()=>store.load({uid,rev:keep.revision},{uid},new Map());
    const changed=[];
    await save();
    const first=await load();
    for(const [index,value] of [[0,89],[130071,141],[mask.length-3,203],[mask.length-2,44],[mask.length-1,77]]){
      alias.setUint8(index,value);
      pixels.data[index%pixels.data.length]=value;
      raw[raw.length-1]=value<<8;
      await save();
      const last=await load();
      changed.push(last.mask===last.selection&&last.mask.length===mask.length&&
        last.mask.every((v,i)=>v===mask[i])&&last.pixels.data.every((v,i)=>v===pixels.data[i])&&
        new Uint32Array(last.values.buffer).at(-1)===value<<8);
    }
    await save();
    const saved=await load();
    saved.mask.fill(0);
    const latest=await load();
    await store.forget(keep);
    return {changed,first:first.mask[0],last:latest.mask[0],live:mask.at(-1)};
  });
  assert.deepEqual(report,{changed:[true,true,true,true,true],first:0,last:89,live:77});
});

test("A session rebuilds missing or damaged blocks from the live page before committing",async t=>{
  const work=workspace(),root=path.join(work.profile,"Recovery-v1"),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const before=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1,uid="rebuild-test",keep={uid};
    const canvas=TypeRPhotoshop.newCanvas(420,241);
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.fillStyle="#778899";ctx.fillRect(0,0,420,241);
    const used=new Map([[1,canvas]]);
    const blob=new File([new Uint8Array(24101).fill(17)],"Page.png",{lastModified:321});
    const mask=new Uint8Array(297113).fill(201);
    const files={"Stories/one.xml":new Uint8Array(94011).fill(34)};
    const save=version=>store.save({uid,name:"Chapter",version,at:0,mask,blob,
      idml:{pkg:{}},package:"shared"},used,files,keep,()=>true);
    const load=async()=>{
      const local={uid};
      const read=await store.load({uid,rev:keep.revision},local,new Map());
      const image=await store.loadPixels(local.pixels.get(1));
      const pixel=Array.from(image.getContext("2d").getImageData(27,98,1,1).data);
      image.width=0;
      const data=new Uint8Array(await read.blob.arrayBuffer());
      const story=read.idml.pkg.files["Stories/one.xml"];
      return [read.version,pixel,data.length,data.at(-1),read.mask.length,read.mask[4],story.length,story.at(-1)];
    };
    window.repairFixture={save,load,store,keep,blob};
    await save(1);
    return load();
  });
  assert.deepEqual(before,[1,[119,136,153,255],24101,17,297113,201,94011,34]);
  const keys=entries(root,".bin");
  assert.ok(keys.length>=5);
  verifyStore(root,keys);
  const page=path.join(root,"rebuild-test.page");
  for(const damage of ["truncated","missing"]){
    for(const key of keys){
      const file=path.join(root,key);
      if(damage==="missing")fs.unlinkSync(file);
      else fs.truncateSync(file,4);
    }
    const original=fs.readFileSync(page);
    const failed=await app.evaluate(async()=>{
      const {blob,save,keep}=repairFixture,revision=keep.revision;
      const slice=blob.slice;
      let attempts=0;
      blob.slice=()=>{attempts++;throw Error("Read interrupted");};
      try{return {saved:await save(-1)};}
      catch{return {attempts,unchanged:keep.revision===revision};}
      finally{blob.slice=slice;}
    });
    assert.deepEqual(failed,{attempts:1,unchanged:true});
    assert.deepEqual(fs.readFileSync(page),original);
    const restored=await app.evaluate(async()=>{
      await repairFixture.save(2);
      return repairFixture.load();
    });
    assert.deepEqual(restored,[2,...before.slice(1)]);
    assert.deepEqual(entries(root,".bin"),keys);
    verifyStore(root,keys);
  }
  await app.evaluate(async()=>{await repairFixture.store.forget(repairFixture.keep);delete window.repairFixture;});
  assert.deepEqual(entries(root,".bin"),[]);
  assert.deepEqual(app.problems,[]);
});

test("Recovery checks every changed strip, a shared typed view and a resized canvas",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1,uid="edited-strips",keep={uid};
    const edge=8*1024*1024;
    const mask=new Uint8Array(edge+77);
    const view=new DataView(mask.buffer,9,mask.byteLength-11);
    const canvas=TypeRPhotoshop.newCanvas(20,27);
    const used=new Map([[1,view],[2,canvas]]);
    const record={uid,name:"Strips",at:0,mask};
    const restore=async()=>{
      if(!await store.save(record,used,null,keep,()=>true))throw Error("Save failed");
      const local={uid},doc=await store.load({uid,rev:keep.revision},local,new Map());
      const part=await store.loadPixels(local.pixels.get(1));
      const image=await store.loadPixels(local.pixels.get(2));
      const sample=[doc.mask[edge-1],doc.mask[edge],doc.mask.at(-3),part.getUint8(edge-10),
        part.getUint8(edge-9),part.getUint8(part.byteLength-1),image.width,image.height];
      image.width=0;
      return sample;
    };
    const first=await restore();
    mask[edge-1]=29;
    canvas.width=31;
    const before=await restore();
    view.setUint8(edge-9,44);
    mask[mask.length-3]=128;
    const after=await restore();
    await store.forget(keep);
    return [first,before,after];
  },null,60000);
  assert.deepEqual(report,[[0,0,0,0,0,0,20,27],[29,0,0,29,0,0,31,27],[29,44,128,29,44,128,31,27]]);
});

test("Reusing a canvas ID never substitutes a previous same-sized image",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const store=TypeRDesktop.recoveryV1,uid="new-surface",keep={uid};
    const image=hex=>{
      const c=TypeRPhotoshop.newCanvas(173,226);
      const ctx=c.getContext("2d",{willReadFrequently:true});
      ctx.fillStyle=hex;ctx.fillRect(0,0,c.width,c.height);
      return c;
    };
    const a=image("#dd1122"),b=image("#aabbcc");
    const save=async (canvas,session)=>{
      if(!await store.save({uid,name:"Canvas",at:0},new Map([[7,canvas]]),null,session,()=>true))throw Error("Save");
    };
    const sample=canvas=>Array.from(canvas.getContext("2d").getImageData(7,9,1,1).data);
    const restore=async(session,previous)=>{
      await store.load({uid,rev:previous.revision},session,new Map());
      return store.loadPixels(session.pixels.get(7));
    };
    await save(a,keep);
    await save(b,keep);
    const local={uid},next=await restore(local,keep);
    const value=sample(next);
    let read=0;
    const ctx=next.getContext("2d"),original=ctx.getImageData.bind(ctx);
    ctx.getImageData=(...args)=>{read++;return original(...args);};
    await save(next,local);
    const fresh={uid},again=await restore(fresh,local);
    await store.forget(fresh);
    return {value,read,again:sample(again)};
  });
  assert.deepEqual(report,{value:[170,187,204,255],read:0,again:[170,187,204,255]});
  assert.deepEqual(app.problems,[]);
});
