"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
function heads(root){
  const found={};
  for(const name of fs.readdirSync(root).filter(n=>n.endsWith(".page"))){
    const data=fs.readFileSync(path.join(root,name));
    const head=JSON.parse(data.subarray(12,12+data.readUInt32LE(8)));
    found[head.name]={...head,file:name};
  }
  return found;
}
async function fixture(t){
  const work=workspace(),root=path.join(work.profile,"Recovery-v1"),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  return {app,work,root};
}
async function makeTabs(count){
  const {app,ops}=TypeRPhotoshop;
  for(let i=0;i<count;i++){
    ops.newDocument({name:"Tab "+i,width:73,height:97,resolution:72,background:"#ffffff"});
    ops.newText(8,9,"Caption "+i);
  }
  await TypeRSession.flush();
  if(app.docs.length!==count||!app.docs.every(d=>TypeRSession.isKept(d)))throw Error("Setup");
  return app.docs.map(d=>d.name);
}
test("Closing tabs leaves later page revisions untouched and preserves order on reopen",async t=>{
  const {app,root}=await fixture(t);
  const names=await app.evaluate(makeTabs,10,30000);
  const before=heads(root);
  assert.equal(Object.keys(before).length,10);
  const remaining=await app.evaluate(async()=>{
    const {app,ops}=TypeRPhotoshop;
    const closed=[app.docs[0],app.docs[2],app.docs[5],app.docs[7]];
    for(const doc of closed)ops.closeDoc(doc);
    await TypeRSession.flush();
    return {kept:app.docs.every(d=>TypeRSession.isKept(d)),list:app.docs.map(d=>d.name)};
  });
  assert.equal(remaining.kept,true);
  const expected=names.filter((_,i)=>![0,2,5,7].includes(i));
  assert.deepEqual(remaining.list,expected);
  assert.deepEqual(heads(root),Object.fromEntries(expected.map(n=>[n,before[n]])));
  await app.reload();
  const after=await app.evaluate(async()=>{
    await TypeRSession.restoring();
    const {app,ops}=TypeRPhotoshop;
    const before=app.docs.map(d=>d.name);
    if(!app.docs.every(d=>TypeRSession.isKept(d)))throw Error("Restored tabs incorrectly marked as pending");
    ops.newDocument({name:"Another",width:37,height:39,resolution:72,background:"#ffffff"});
    app.docs.unshift(app.docs.pop());
    const changed=!app.docs.every(d=>TypeRSession.isKept(d));
    await TypeRSession.flush();
    return {before,changed,names:app.docs.map(d=>d.name),kept:app.docs.every(d=>TypeRSession.isKept(d))};
  });
  assert.deepEqual(after.before,expected);
  assert.equal(after.kept,true);
  assert.equal(after.changed,true);
  const order=Object.values(heads(root)).sort((a,b)=>a.at-b.at);
  assert.equal(new Set(order.map(row=>row.at)).size,order.length);
  assert.deepEqual(order.map(h=>h.name),after.names);
  await app.reload();
  assert.deepEqual(await app.evaluate(async()=>{
    await TypeRSession.restoring();
    return {active:TypeRPhotoshop.app.doc.name,list:TypeRPhotoshop.app.docs.map(d=>d.name)};
  }),{active:"Another",list:after.names});
  assert.deepEqual(app.problems,[]);
});

test("Close All splits long batches and can fall back to individual removals",async t=>{
  const {app,root}=await fixture(t);
  await app.evaluate(makeTabs,67,60000);
  const log=await app.evaluate(async()=>{
    const {app,ops}=TypeRPhotoshop,store=TypeRDesktop.recoveryV1;
    const batch=store.forgetMany,one=store.forget,calls=[];
    store.forgetMany=async keeps=>{
      calls.push(keeps.length);
      if(keeps.length<64)throw Error("Simulated unavailable batch");
      return batch(keeps);
    };
    store.forget=async keep=>{calls.push(1);return one(keep);};
    try{
      for(const doc of [...app.docs])ops.closeDoc(doc);
      await TypeRSession.flush();
      return calls;
    }finally{store.forgetMany=batch;store.forget=one;}
  },null,30000);
  assert.deepEqual(log,[64,3,1,1,1]);
  assert.deepEqual(heads(root),{});
  assert.deepEqual(fs.readdirSync(root).filter(n=>n.endsWith(".bin")),[]);
  await app.reload();
  assert.equal(await app.evaluate(()=>TypeRPhotoshop.app.docs.length),0);
  assert.deepEqual(app.problems,[]);
});

test("A failed tab cleanup leaves the next page recoverable and retries later",async t=>{
  const {app,root}=await fixture(t);
  const names=await app.evaluate(makeTabs,4);
  const before=heads(root);
  const missing=path.join(root,before[names[0]].file),moved=missing+".held";
  fs.renameSync(missing,moved);
  try{
    await app.evaluate(async()=>{
      const {app,ops}=TypeRPhotoshop;
      for(const doc of app.docs.slice(0,3))ops.closeDoc(doc);
      ops.newText(11,14,"After failed unlink");
      await TypeRSession.flush();
    });
    const after=heads(root);
    assert.deepEqual(Object.keys(after),[names[3]]);
    assert.notEqual(after[names[3]].rev,before[names[3]].rev);
  }finally{fs.renameSync(moved,missing);}
  await app.evaluate(()=>TypeRSession.flush());
  assert.deepEqual(Object.keys(heads(root)),[names[3]]);
  await app.reload();
  assert.deepEqual(await app.evaluate(async()=>{
    await TypeRSession.restoring();
    const {docs,doc}=TypeRPhotoshop.app;
    return [docs.length,doc.name,doc.state.layers.at(-1).name];
  }),[1,names[3],"After failed unlink"]);
});

test("Only completed tab snapshots are acknowledged, even when one member fails",async t=>{
  const {app,root}=await fixture(t);
  const names=await app.evaluate(makeTabs,7,30000);
  const before=heads(root);
  // One tab cannot be overwritten. Others, including its neighbours in
  // the same group, should be readable after restart.
  const refused=path.join(root,before[names[2]].file),held=refused+".saved";
  fs.renameSync(refused,held);fs.mkdirSync(refused);
  try{
    const edited=await app.evaluate(async()=>{
      const {app}=TypeRPhotoshop,store=TypeRDesktop.recoveryV1;
      const batch=store.batch;
      TypeRPhotoshop.setActiveDoc(app.docs[0]);
      let groups=0;
      if(batch)store.batch=()=>{groups++;return batch();};
      try{
        for(let i=0;i<app.docs.length;i++)app.docs[i].name="Edited "+i;
        await TypeRSession.flush();
        return {flags:app.docs.map(d=>TypeRSession.isKept(d)),groups,
          active:localStorage.getItem('typer.web.activeDocument')};
      }finally{if(batch)store.batch=batch;}
    });
    assert.deepEqual(edited.flags,names.map((_,i)=>i!==2));
    assert.equal(edited.groups,1);
    assert.equal(edited.active,before[names[0]].uid);
  }finally{fs.rmdirSync(refused);fs.renameSync(held,refused);}
  const after=heads(root);
  assert.deepEqual(after[names[2]],before[names[2]]);
  for(let i=0;i<names.length;i++)if(i!==2)assert.notEqual(after["Edited "+i].rev,before[names[i]].rev);
  await app.evaluate(()=>TypeRSession.flush());
  assert.equal(Object.keys(heads(root)).length,7);
  await app.reload();
  assert.deepEqual(await app.evaluate(async()=>{
    await TypeRSession.restoring();
    return TypeRPhotoshop.app.docs.map(d=>[d.name,d.state.layers.at(-1).name]);
  }),names.map((_,i)=>["Edited "+i,"Caption "+i]));
});

test("The active tab is committed first and queued pages are rechecked before publication",async t=>{
  const {app,root}=await fixture(t);
  const state=await app.evaluate(async()=>{
    const {app,ops}=TypeRPhotoshop,store=TypeRDesktop.recoveryV1;
    const batch=store.batch;
    for(let i=0;i<21;i++){
      ops.newDocument({name:"Batch "+i,width:101,height:120,resolution:72,background:"#ffffff"});
      ops.newText(8,9,"Initial "+i);
    }
    const closed=app.docs[1],changed=app.docs[3],top=app.doc;
    let active=false,seen=0;
    if(batch)store.batch=()=>{
      const group=batch(),add=group.add;
      group.add=async function(...args){
        if(++seen===5){
          active=TypeRSession.isKept(top);
          ops.closeDoc(closed);
          changed.name="After staging";
        }
        return add(...args);
      };
      return group;
    };
    try{
      await TypeRSession.flush();
      const flags=[TypeRSession.isKept(changed),TypeRSession.isKept(top)];
      await TypeRSession.flush();
      return {seen,active,flags,all:app.docs.every(d=>TypeRSession.isKept(d))};
    }finally{if(batch)store.batch=batch;}
  },null,30000);
  assert.deepEqual(state,{seen:21,active:true,flags:[false,false],all:true});
  assert.equal(Object.keys(heads(root)).length,20);
  assert.ok(!heads(root)["Batch 1"]);
  await app.reload();
  assert.deepEqual(await app.evaluate(async()=>{
    await TypeRSession.restoring();
    return TypeRPhotoshop.app.docs.map(d=>d.name);
  }),Array.from({length:21},(_,i)=>i===3?"After staging":"Batch "+i).filter(n=>n!=="Batch 1"));
  assert.deepEqual(app.problems,[]);
});
test("An interrupted group cannot supersede the last readable tabs",async t=>{
  const {app,root}=await fixture(t);
  const names=await app.evaluate(makeTabs,3);
  const before=heads(root);
  const result=await app.evaluate(async heads=>{
    const {epoch}=await TypeRDesktop.recoveryV1.opened;
    const pages=[],packets=[],encode=new TextEncoder();
    for(const {uid,name,at,rev} of heads){
      const head=encode.encode(JSON.stringify({uid,name,at,blocks:[],rev:""}));
      const data=new Uint8Array(4+head.length+7);
      new DataView(data.buffer).setUint32(0,head.length,true);
      data.set(head,4);
      data.set([4,0,0,0,91,49,44],4+head.length);
      pages.push({uid,rev,bytes:data.length});packets.push(data);
    }
    const body=new Uint8Array(await new Blob(packets).arrayBuffer());
    const errors=[];
    for(const size of [body.length,body.length-1]){
      const info={epoch,pages,length:body.length+1};
      errors.push(await __typerTestCall("recovery/commit-many",info,body.subarray(0,size))
        .then(()=>"accepted",e=>e.name));
    }
    return errors;
  },names.map(n=>before[n]));
  assert.deepEqual(result,["DataError","DataError"]);
  assert.deepEqual(heads(root),before);
  await app.reload();
  assert.deepEqual(await app.evaluate(async()=>{
    await TypeRSession.restoring();
    return TypeRPhotoshop.app.docs.map(d=>d.name);
  }),names);
  assert.deepEqual(app.problems,[]);
});
