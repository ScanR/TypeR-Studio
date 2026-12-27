"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const scenario=require("../benchmarks/actions.cjs");
test("Photoshop actions, nested commands and playback speed",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("preflight traverses disabled, recursive and shared actions in the same order",async t=>{
    const report=await app.evaluate(async()=>{
      const ATN=TypeRATN,M=ATN.make,A=TypeRActions,D=TypeRDesktop;
      await D.layoutReady;
      const engine=D.actionCheck;
      const called=name=>M.play({set:"Traversal",action:name});
      const disabled=()=>M.desaturate({},{enabled:false});
      const pack=ATN.file("Traversal",[
        ATN.action("Root",[disabled(),called("First"),called("Second"),M.desaturate()]),
        ATN.action("First",[called("Root"),M.makeLayer({name:"Good"}),called("Child")]),
        ATN.action("Second",[M.feather({radius:5})]),
        ATN.action("Child",[called("First"),called("Second"),M.desaturate()])
      ]);
      const [set]=A.loadBytes(ATN.write(pack),"Traversal.atn");
      let hits=0,probes=0,checks=0,blocked=0;
      const trace=(action,from,inspect)=>{
        hits++;
        return engine(action,from,item=>{probes++;return inspect(item);});
      };
      for(let bits=0;bits<128;bits++){
        let i=0;
        for(const entry of set.actions)for(const item of entry.items)item.enabled=!(bits&(1<<(i++%7)));
        for(const a of set.actions){
          D.actionCheck=undefined;
          const before=A.unplayable(a);
          D.actionCheck=trace;
          const after=A.unplayable(a);
          if(JSON.stringify(before)!==JSON.stringify(after))throw Error("Wrong preflight at "+a.name+"/"+bits);
          if(after)blocked++;
          checks++;
        }
      }
      D.actionCheck=engine;
      const long=Array.from({length:32768},(_,i)=>({items:[i]}));
      const first=engine(long[0],0,i=>long[i+1]||false);
      return {hits,probes,checks,blocked,first};
    });
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.hits,512);assert.equal(report.checks,512);
    assert.equal(report.first,32767);assert.ok(report.blocked>100&&report.probes>512);
  });
  await t.test("run nested actions by name and index, skip a disabled command, undo the entire batch",async t=>{
    const results=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const called=name=>M.play({set:"Nested",action:name});
      const [set]=A.loadBytes(ATN.write(ATN.file("Nested",[
        ATN.action("Parent",[M.makeGroup({name:"Main"}),called("Child"),M.makeLayer({name:"Finish"}),called("Turn")]),
        ATN.action("Child",[M.makeLayer({name:"Inside"}),M.desaturate({},{enabled:false}),M.setLayer({opacity:57}),
          M.selectRect({left:11,top:21,right:61,bottom:78}),M.fill({color:{red:76,green:25,blue:82}}),M.deselect()]),
        ATN.action("Turn",[M.selectLayer({index:3}),M.renameLayer({name:"Marked"}),M.hideLayer(),M.showLayer()]),
        ATN.action("Recursive",[called("Recursive")]),
        ATN.action("Missing",[called("Gone")]),
        ATN.action("Error",[M.selectLayer({name:"Nowhere"})])
      ])),"Nested.atn");
      const player=D.actionSequence;
      const trace={lanes:0,depths:[],paints:0};
      const runs=[];
      for(const fast of [false,true]){
        D.actionSequence=fast?(...args)=>{
          const cursor=player(...args);
          trace.lanes++;
          trace.depths.push(args[1].depth);
          const paint=cursor.shown;
          cursor.shown=()=>{trace.paints++;paint();};
          return cursor;
        }:undefined;
        const doc=ops.newDocument({name:"Job.psd",width:220,height:170,resolution:72,background:"#ffffff"});
        const result=await A.playForBatch(set.actions[0],doc);
        const snapshot=()=>{
          const c=PS.newCanvas(220,170).getContext("2d",{willReadFrequently:true});
          PS.paintDoc(doc,c);
          return {names:doc.state.layers.map(l=>[l.kind,l.name,l.opacity,l.visible]),steps:doc.historyIndex,
            ink:Array.from(c.getImageData(25,41,1,1).data)};
        };
        const before=snapshot();
        ops.undo();const undone=snapshot();
        ops.redo();const redone=snapshot();
        const errors=[];
        for(const i of [3,4,5])errors.push(await A.playForBatch(set.actions[i],doc));
        runs.push({result,before,undone,redone,errors});
        ops.closeDoc(doc);
      }
      D.actionSequence=player;
      return {trace,runs};
    });
    t.diagnostic(JSON.stringify({trace:results.trace,before:results.runs[1].before,summary:results.runs[1].result}));
    const [old,now]=results.runs;
    assert.deepEqual(now,old);
    assert.deepEqual(now.result,{error:null,summary:{played:13,disabled:1,errors:[]}});
    assert.equal(now.before.steps,1);
    assert.deepEqual(now.before,now.redone);
    assert.equal(now.undone.names.length,1);
    assert.ok(now.errors.every(f=>f.error!==null));
    assert.ok(results.trace.depths.includes(8)&&results.trace.lanes>=12);
  });
  await t.test("grouped and accelerated playback preserves the layer alpha and names",async t=>{
    const report=await app.evaluate(scenario,null,60000);
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.hash,"bd801e6a");
    assert.equal(report.played,288);
    assert.equal(report.steps,3);
  });
  await t.test("Escape can interrupt a burst, and the next invocation starts fresh",async t=>{
    const report=await app.evaluate(async()=>{
      const {ops}=TypeRPhotoshop,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const doc=ops.newDocument({name:"Stop.psd",width:180,height:240,resolution:72,background:"#ffffff"});
      const items=Array.from({length:180},(_,i)=>M.makeLayer({name:"Layer "+i}));
      const a=ATN.action("Interrupt",items);
      const task=A.playAction(a);
      setTimeout(()=>window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})),0);
      const progress=await task;
      const next=await A.playAction(ATN.action("Next",[M.renameLayer({name:"Again"})]));
      return {progress,next,name:doc.state.layers.at(-1).name,running:A.playing};
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.progress.played>0&&report.progress.played<180);
    assert.equal(report.running,false);
    assert.equal(report.next.played,1);
    assert.equal(report.name,"Again");
  });
  await t.test("the panel refreshes between groups and is current on error or completion",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop,A=TypeRActions,M=TypeRATN.make,ATN=TypeRATN;
      const doc=ops.newDocument({name:"Panels.psd",width:65,height:80,resolution:72,background:"#ffffff"});
      ops.newLayer("Draft");
      const queue=D.deferActionFrame;
      let requested=0,painted=0;
      D.deferActionFrame=fn=>{
        const pending=queue(()=>{painted++;fn();});
        if(pending)requested++;
        return pending;
      };
      const panels=()=>({items:document.querySelectorAll("#history li").length,
        label:document.querySelector("#history li.is-on .history__name")?.textContent,
        expected:doc.history[doc.historyIndex].name,entries:doc.history.length});
      const items=Array.from({length:96},(_,i)=>M.renameLayer({name:"Change "+i}));
      const done=await A.playAction(ATN.action("Rename",items));
      const first=panels();
      const incomplete=await A.playForBatch(ATN.action("Interrupted",[M.renameLayer({name:"One more"}),M.desaturate()]),doc);
      const last=panels();
      const outside=queue(()=>{throw Error("Pending after playback");});
      D.deferActionFrame=queue;
      ops.closeDoc(doc);
      return {requested,painted,completed:done.played,first,stopped:!!incomplete.error,last,outside};
    });
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.completed,96);
    assert.ok(report.requested>=96&&report.painted>1&&report.painted<report.requested);
    assert.ok(report.stopped);
    assert.equal(report.outside,false);
    for(const entry of [report.first,report.last]){
      assert.equal(entry.label,entry.expected);
      assert.equal(entry.items,entry.entries);
    }
  });
  await t.test("the step and pause controls carry across nested commands",async()=>{
    const report=await app.evaluate(()=>{
      const D=TypeRDesktop,run={depth:0,pace:{},summary:{disabled:0},cancelled:()=>false};
      const skipped={enabled:false},ok={enabled:true},commands=[skipped,ok,ok,ok];
      const options={performance:"pause",pause:3};
      const make=path=>D.actionSequence(commands,path,options,8,()=>()=>{},()=>false,Error,Error);
      const parent=make(run),cursor=parent[Symbol.iterator](),first=cursor.next().value.delay;
      const child=make({...run,depth:1}),nested=Array.from(child,x=>x.delay);
      child.close();
      options.performance="step";
      const returned=cursor.next().value.delay;
      options.performance="accelerated";
      const fast=cursor.next().value.delay;
      const ended=cursor.next().done;
      parent.close();
      options.performance="pause";
      const batch=make({...run,many:true}),all=Array.from(batch,x=>x.delay);
      batch.close();
      return {first,nested,returned,fast,ended,all,skipped:run.summary.disabled};
    });
    assert.deepEqual(report,{first:0,nested:[4000,4000,4000],returned:1000,fast:0,ended:true,all:[0,0,0],skipped:3});
  });
  assert.deepEqual(app.problems,[]);
});
