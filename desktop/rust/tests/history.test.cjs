"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
async function exercise(big){
  const PS=TypeRPhotoshop,D=TypeRDesktop,measure=D.scanHistory;
  await D.layoutReady;
  let seed=414726;
  const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  // Actual typed views and aliased backing stores, with virtual dimensions
  // for pages larger than 256 MiB. No need to allocate gigabytes of pixels.
  const surfaces=Array.from({length:304},(_,i)=>({width:i%8?128+i:3987,height:i%8?21+i:7362}));
  const buffer=new ArrayBuffer(10000);
  const bytes=[new Uint8Array(buffer,0,5000),new Uint8Array(buffer,3000,5000),new Uint16Array(buffer,504,961)];
  const source=()=>surfaces[rand(surfaces.length)];
  const mask=()=>({mask:{data:bytes[rand(bytes.length)],alpha:new Uint8Array(rand(200))}});
  const op=()=>({t:"image",canvas:source(),source:{canvas:source()},clip:{canvas:source()},pieces:[{canvas:source()}]});
  const list=()=>Array.from({length:1+rand(4)},op);
  const layer=()=>({bitmap:source(),paint:rand(3)?[]:list(),
    raster:rand(8)?undefined:{bitmap:source(),display:source()},
    mask:rand(5)?undefined:{canvas:source(),paint:list()}});
  const status={matches:0,trimmed:0,measured:0,visits:0,sizes:0,history:0};
  const scan=(doc,limit,fast)=>{
    const target={...doc,history:doc.history.slice()};
    D.scanHistory=fast?((doc,limit,min,visit,n)=>{
      const result=measure(doc,limit,min,(...args)=>{status.visits++;visit(...args);},item=>{status.sizes++;return n(item);});
      if(result===undefined){
        D.scanHistory=measure;
        throw Error("History not measured "+JSON.stringify({limit,status,count:doc.history.length}));
      }
      status.measured++;
      return result;
    }):undefined;
    const value=PS.scanHistory(target,limit);
    const dropped=doc.history.length-target.history.length;
    return {value,step:target.historyIndex,dropped,first:target.history[0].id};
  };
  for(let trial=0;trial<(big?200:40);trial++){
    const count=1+rand(150);
    let layers=Array.from({length:1+rand(38)},layer);
    const history=Array.from({length:count},(_,id)=>{
      if(rand(4)){
        layers=layers.slice();
        const i=rand(layers.length);
        if(rand(3))layers[i]=layer();
        else layers[i]={...layers[i],paint:[...layers[i].paint,op()]};
      }
      return {id,state:{layers,selection:rand(3)?null:mask(),lastSelection:rand(4)?null:mask()}};
    });
    const pos=rand(count);
    const doc={state:trial%4===0?{...history[pos].state,selection:mask()}:history[pos].state,historyIndex:pos,history};
    status.history+=count;
    for(const limit of [Infinity,0,256*1024*1024,-256,1073741824,2**34-1,1024,rand(1e8)]){
      // A detached canvas can become empty, even when the frame is shared.
      source().width=rand(4500);
      const a=scan(doc,limit,false),b=scan(doc,limit,true);
      if(JSON.stringify(a)!==JSON.stringify(b))throw Error(JSON.stringify({trial,pos,count,limit,a,b}));
      if(b.dropped)status.trimmed++;
      status.matches++;
    }
  }
  D.scanHistory=measure;
  return status;
}
test("History budgets, shared pixels and branching undo in the Rust editor",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const editor=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),editor.replace("window.TypeRPhotoshop = {",
    "window.TypeRPhotoshop = { scanHistory, trimOpenHistory, pushHistory,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("all retained bytes and indices match the original bounded walk",async t=>{
    const report=await app.evaluate(exercise,!!process.env.TYPER_LARGE_TESTS,90000);
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.matches,report.measured);
    // One catalogue rollover may need to revisit the current page.
    assert.ok(report.visits<=report.history+report.matches/8+150);
    assert.ok(report.trimmed>=100&&report.matches>=320&&report.sizes>10000);
  });
  await t.test("limit, branch, rapid typing, gestures, save barriers and independent pages",async t=>{
    const report=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,D=TypeRDesktop,{ops}=PS;
      const native=[D.historyDepth,D.mergeEdits,D.scanHistory];
      const simulate=enabled=>{
        let next=0;
        const make=()=>{
          const doc={state:{layers:[],activeIds:[]},history:[],historyIndex:-1,width:100,height:64,resolution:72};
          PS.pushHistory(doc,"Open");
          doc.savedId=doc.history[0].id;
          return doc;
        };
        [D.historyDepth,D.mergeEdits,D.scanHistory]=enabled?native:[];
        const doc=make();
        const add=(coalesce,which=doc,stamp={})=>ops.changeDoc(which,"Layer "+(++next),{layers:[{id:next,kind:"raster",...stamp}]},{coalesce});
        const summary=[];
        const track=(...docs)=>{
          for(const d of docs)summary.push([d.historyIndex,d.history.length,d.history[0].name,d.history.at(-1).name,
            d.state.layers[0]?.id,PS.isDirty(d)]);
        };
        for(let i=0;i<298;i++)add();
        track(doc);
        ops.stepDoc(doc,46);
        add("type");add("type");track(doc);
        ops.markSaved(doc);
        add("type");add("type");track(doc);
        doc.history.at(-1).time=0;
        add("type");track(doc);
        add("gesture:selected");
        doc.history.at(-1).time=0;
        add("gesture:selected");track(doc);
        ops.sealHistory(doc);
        add("gesture:selected");track(doc);
        ops.groupHistory(doc,doc.history[43].id,"Merged");track(doc);
        ops.stepDoc(doc,4);track(doc);
        const live=PS.app.docs,a=make(),b=make(),c=make();
        for(const d of [a,b,c])for(let i=0;i<44;i++)add(null,d,{bitmap:{width:1700,height:1100}});
        track(a,b,c);
        PS.app.docs=[a,b,c];
        try{PS.trimOpenHistory(b);track(a,b,c);}finally{PS.app.docs=live;}
        return summary;
      };
      return {reference:simulate(false),current:simulate(true)};
    });
    t.diagnostic(JSON.stringify(report.current.map(row=>row[1])));
    assert.deepEqual(report.current,report.reference);
    assert.equal(report.current[0][1],150);
    assert.equal(report.current[1][1],48);
    assert.equal(report.current[2][1],49);
    assert.ok(report.current.at(-3)[1]<report.current.at(-2)[1]);
  });
  await t.test("oversized and invalid catalogues do not discard any entries",async()=>{
    const report=await app.evaluate(()=>{
      const D=TypeRDesktop;
      const check=(length,add)=>{
        const state={};
        const doc={state,historyIndex:length-1,history:Array.from({length},()=>({state:{}}))};
        const result=D.scanHistory(doc,0,10,add,item=>item.length);
        return [result===undefined,doc.historyIndex,doc.history.length];
      };
      const long=check(4097,()=>{});
      const invalid=check(20,(_,target)=>target.add(null));
      const many=check(12,(_,target)=>{const a=[];for(let i=0;i<131073;i++)target.add(a);});
      const valid=check(12,(_,target)=>target.add([]));
      return [long,invalid,many,valid];
    });
    assert.deepEqual(report,[[true,4096,4097],[true,19,20],[true,11,12],[false,11,12]]);
  });
  assert.deepEqual(app.problems,[]);
});
