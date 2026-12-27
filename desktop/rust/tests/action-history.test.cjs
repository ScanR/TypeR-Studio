"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");

test("Grouped undo for long actions",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("a single undo includes more commands than the entire undo list",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const doc=ops.newDocument({name:"Long.psd",width:64,height:64,resolution:72,background:"#ffffff"});
      ops.newLayer("Before");
      ops.markSaved(doc);
      const items=Array.from({length:190},(_,i)=>M.renameLayer({name:"Stage "+i}));
      const response=await A.playForBatch(ATN.action("Long",items),doc);
      const after=doc.state.layers.at(-1).name;
      ops.undo();
      const undone=doc.state.layers.at(-1).name,clean=!PS.isDirty(doc);
      ops.redo();
      const redone=doc.state.layers.at(-1).name,dirty=PS.isDirty(doc);
      ops.closeDoc(doc);
      return {played:response.summary.played,after,undone,redone,clean,dirty};
    });
    t.diagnostic(JSON.stringify(report));
    assert.deepEqual(report,{played:190,after:"Stage 189",undone:"Before",redone:"Stage 189",clean:true,dirty:true});
  });
  await t.test("one action per page preserves the undo list, including a full list and an undone branch",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const pages=[0,68,156].map((n,i)=>{
        const doc=ops.newDocument({name:"Stage "+i+".psd",width:65,height:63,resolution:72,background:"#ffffff"});
        ops.newLayer("Before");
        for(let j=0;j<n;j++)ops.setLayerProps(doc.state.layers.at(-1).id,{name:"Start "+j},"Rename Layer");
        if(n===68)ops.undo();
        return doc;
      });
      const ids=pages.map(d=>d.history.slice(0,d.historyIndex+1).map(h=>h.id).slice(-149));
      const items=Array.from({length:110},(_,i)=>M.renameLayer({name:"Stage "+i}));
      const response=await A.playOnPages(ATN.action("Many",items),pages);
      const results=pages.map((doc,i)=>({
        steps:doc.historyIndex,
        before:doc.history.at(-2).state.layers.at(-1).name,
        after:doc.state.layers.at(-1).name,
        preserved:JSON.stringify(doc.history.slice(0,-1).map(h=>h.id))===JSON.stringify(ids[i]),
        last:doc.historyIndex+1===doc.history.length
      }));
      for(const doc of pages)ops.closeDoc(doc);
      return {played:response.summary.played,done:response.done,results};
    });
    t.diagnostic(JSON.stringify(report));
    assert.deepEqual(report,{played:330,done:3,results:["Before","Start 66","Start 155"].map((before,i)=>({
      before,after:"Stage 109",steps:[2,69,149][i],last:true,preserved:true
    }))});
  });
  await t.test("an action may itself step back, edit the old state and then redo inside the group",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const doc=ops.newDocument({name:"Prior.psd",width:64,height:64,resolution:72,background:"#ffffff"});
      ops.newLayer("Original");
      ops.newLayer("Copy");
      const history=order=>ATN.step("select",{null:ATN.ref(ATN.refEnum("HstS","Ordn",order))});
      const action=ATN.action("Rewind",[history("Prvs"),M.renameLayer({name:"Changed"}),history("Prvs"),history("Nxt ")]);
      const {played}=await A.playAction(action);
      const snapshot=()=>doc.state.layers.slice(1).map(l=>l.name);
      const after=snapshot();
      ops.undo();const before=snapshot();
      ops.redo();const redo=snapshot();
      ops.closeDoc(doc);
      return {played,before,after,redo};
    });
    t.diagnostic(JSON.stringify(report));
    assert.deepEqual(report,{played:4,before:["Original","Copy"],after:["Changed"],redo:["Changed"]});
  });
  await t.test("the History panel displays the action name even for a single command",async()=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,A=TypeRActions,M=TypeRATN.make,ATN=TypeRATN;
      const other=ops.newDocument({name:"Not active.psd",width:160,height:80,resolution:72,background:"#ffffff"});
      const doc=ops.newDocument({name:"One.psd",width:160,height:80,resolution:72,background:"#ffffff"});
      ops.newLayer("Draft");
      const rows=()=>({expected:doc.history[doc.historyIndex].name,shown:document.querySelector("#history li.is-on .history__name")?.textContent});
      const names=[];
      for(const name of ["First rename","Second rename","More"]){
        const items=[M.renameLayer({name})];
        if(name==="More")items.push(M.hideLayer(),M.showLayer());
        await A.playAction(ATN.action(name,items));
        names.push(rows());
      }
      ops.undo();names.push(rows());
      ops.redo();names.push(rows());
      ops.closeDoc(doc);ops.closeDoc(other);
      return names;
    });
    for(const {expected,shown} of report)assert.equal(shown,expected);
    assert.deepEqual(report[1],report[3]);
    assert.deepEqual(report[2],report[4]);
  });
  await t.test("one history entry per step still respects the usual limit",async t=>{
    await app.evaluate(()=>localStorage.setItem("typer.web.actions",JSON.stringify({version:1,playback:{single:false}})));
    await app.evaluate(()=>TypeRSession.flush());
    await app.reload();
    const report=await app.evaluate(async()=>{
      const {ops}=TypeRPhotoshop,A=TypeRActions,ATN=TypeRATN,M=ATN.make;
      const doc=ops.newDocument({name:"All.psd",width:61,height:62,resolution:72,background:"#ffffff"});
      ops.newLayer("First");
      const items=Array.from({length:170},(_,i)=>M.renameLayer({name:"Stage "+i}));
      const {played}=await A.playAction(ATN.action("All changes",items));
      ops.undo();
      return {played,entries:doc.history.length,index:doc.historyIndex,name:doc.state.layers.at(-1).name};
    });
    t.diagnostic(JSON.stringify(report));
    assert.deepEqual(report,{played:170,entries:150,index:148,name:"Stage 168"});
  });
  assert.deepEqual(app.problems,[]);
});
