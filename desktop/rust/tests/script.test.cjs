"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const benchmark=require("../benchmarks/script.cjs");

function capture(){
  let web;
  Object.defineProperty(window,"__typerWeb",{configurable:true,get:()=>web,set(value){
    web=value;
    const connect=value.connectScriptStore;
    value.connectScriptStore=store=>{window.testStore=store;return connect(store);};
  }});
}
async function cases({count,body}){
  const D=TypeRDesktop;
  await D.layoutReady;
  let storage={};
  const get=await Function("readPanelStorage","return (async()=>{"+body+"})()")(()=>storage);
  const old=D.scriptLine;
  let encounters=0,comparisons=0;
  let seed=3412;
  const pick=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const any=a=>a[pick(a.length)];
  const spaces=[" ","  ","\uFEFF","\u2001","\t","\u00a0","\r","  \t",""];
  const marks=["*","__","___","***","~~~~","~~","[","]","**__","_",""];
  const plain=["A","X","x","#","## ","b","//:","//","//: tête","OC::","OC:","Page","Saku","[a]","rem","-",
    "  ","😃","\u0085","️","\ufeff","\u0301","א","ل","क","々","\ud800","\udfff"];
  const choose=()=>Array.from({length:pick(11)},()=>any(plain)).join("");
  const heading=()=>{
    const page=any(["Page","page","PAGE","PaGe","Pages","Page-","PagE","Pâge"]);
    const title=page+any(spaces)+any(["1","2","0007","007","0","42","999999","9007199254740991","9007199254740992","1.5","123456789012345678901234567890"]);
    const raw=title+any(["","__","*","","","~~"])+any(spaces)+any(["",": titre","-","\u2013suite","\u2014note","..."," : \u2028X","."," .","",""]);
    const wrapper=(v)=>{const a=any(marks);return pick(3)?a+any(spaces)+v+any(spaces)+a:v;};
    return any(["## ","# ","","###### ","","####### "])+wrapper(pick(2)?"["+wrapper(raw)+"]":raw)+any(["  ###","",""," ##",""]);
  };
  const entry=()=>pick(4)?pick(2)?choose():heading():any(["Page 3","\uFEFFPage 18\u00A0","Page 42: Suite","## Page 2","", "//: Réplique","## notes"]);
  const errors=[];
  const measure=()=>{
    D.scriptLine=null;
    const a=get();
    D.scriptLine=(...args)=>{
      const result=old(...args);
      if(result!==undefined)encounters++;
      return result;
    };
    const b=get();
    if(JSON.stringify(a)!==JSON.stringify(b)&&errors.length<3)errors.push({a,b,text:storage.tabs?.[1]?.text?.slice(-225)});
    comparisons++;
  };
  try{
    for(let i=0;i<count;i++){
      const n=1+pick(24),rows=Array.from({length:n},entry);
      const tab={text:rows.join("\n")+"\nLast",currentLineIndex:n,id:"b"};
      storage={tabs:[null,tab,{id:"a",text:"A\nB",currentLineIndex:1}],currentTabId:"b",
        resetLineCounterOnPage:!!pick(2),currentStyleId:pick(2)?"main":"disabled",
        styles:[null,{id:"main",name:"Bulle",prefixes:["OC:","b","OC::","rem","//: tête"]},
          {id:"disabled",prefixesDisabled:true,name:"Action",prefixes:["Last"]}],
        ignoreLinePrefixes:pick(2)?undefined:["##","X","rem","A"," "],
        ignoreTags:pick(2)?["x","[a]","a","A","OC","b","😃"]:["[a]","//"]};
      measure();
      tab.currentLineIndex=pick(n+2);measure();
      storage.resetLineCounterOnPage=!storage.resetLineCounterOnPage;measure();
      tab.text="Page 8\n"+tab.text;tab.currentLineIndex=pick(n+2);measure();
      storage.currentTabId="a";measure();
    }
    const rows=Array.from({length:550},entry);
    const tab={id:"i",text:rows.join("\n"),currentLineIndex:549};
    storage={tabs:[tab],currentTabId:"i",ignoreTags:["xy","z","a"]};
    for(let i=0;i<80;i++){
      rows[any([0,1,62,63,64,127,128,510,511,512,513,549])]=entry();
      tab.text=rows.join("\n");
      if(i%11===0)storage.ignoreTags[0]=choose()||"!";
      for(const at of [549,512,128,65,64,63,1,pick(rows.length)]){tab.currentLineIndex=at;measure();}
    }
  }finally{D.scriptLine=old;}
  return {comparisons,encounters,errors};
}
test("Line numbers for the lettering script",async t=>{
  const work=workspace(),app=await launch({...work,options:{frameInit:String(capture),lang:"en"}});
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("filters, headings, counter restarts and edits match TypeR",async t=>{
    const helper=benchmark.toString();
    const body=helper.slice(helper.indexOf("const src="),helper.indexOf("  const lines="))+
      'return Function("readPanelStorage",src.slice(a,b)+"return typerLine;")(readPanelStorage);';
    const report=await app.evaluate(cases,{body,count:process.env.TYPER_LARGE_TESTS?2300:420},120000);
    t.diagnostic(JSON.stringify(report));
    assert.deepEqual(report.errors,[]);
    assert.equal(report.encounters,report.comparisons);
  });
  await t.test("the panel saves the selected line and the status bar follows page jumps",async t=>{
    await app.waitForFunction(()=>document.querySelector("#panel-frame")?.contentWindow?.testStore);
    for(const [index,active,words,where] of [[4,4,"Here","Page 64 · Line 2"],[5,7,"Final!","Page 65 · Line 1"],[9,9,"Oui.","Page 65 · Line 2"]]){
      await app.evaluate(i=>{
        const store=document.getElementById("panel-frame").contentWindow.testStore;
        if(i===4)store.dispatch({type:"setText",text:"### Page 64\n## abc\n\n//: One\nHere\nPage 65: Salut\n\nFinal!\n## skipped\nOui.\n## cache"});
        store.dispatch({type:"setCurrentLineIndex",index:i});
      },index);
      await app.waitForFunction(expected=>{
        const status=document.getElementById("status-typer");
        return !status.hidden&&status.textContent.endsWith(expected);
      },words);
      const state=await app.evaluate(()=>{
        const data=JSON.parse(TypeRKit.read(TypeRKit.activeStoragePath())||"{}");
        const tab=data.tabs?.find(s=>s.id===data.currentTabId);
        return {position:tab.currentLineIndex,label:document.querySelector("#status-typer b").textContent};
      });
      t.diagnostic(JSON.stringify(state));
      assert.equal(state.position,active);
      assert.ok(state.label.startsWith(where));
    }
  });
  assert.deepEqual(app.problems,[]);
});
