"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
const benchmark=require("../benchmarks/links.cjs");

async function cases(trials){
  const bindings=TypeRDesktop;
  await bindings.layoutReady;
  const source=await(await fetch("./lettering.js")).text();
  const between=(left,right)=>{
    const a=source.indexOf(left),b=source.indexOf(right,a);
    if(a<0||b<=a)throw Error("Missing helper "+left);
    return source.slice(a,b);
  };
  const make=Function("window","host","group","writable","textOf","activeLayer","ops","read",
    between("  let store;","  let scriptPanel;")+between("  function candidate(","  // Keep the existing line breaks")+
    between("  function correctionTarget(","  function watchCorrections(")+
    "\nstore={getState:read};return {indexOf,bindPaste,candidate,correctionTarget};");
  let state,active;
  const api=desktop=>make({TypeRQuickLettering:()=>null,TypeRDesktop:desktop},{},null,
    l=>l&&!l.locked&&!l.locks?.pixels,l=>l.text,()=>active,{splitTextRefusal:l=>l.refuse},()=>state);
  const old=api(null),rust=api(bindings);
  let seed=70635;
  const pick=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const one=list=>list[pick(list.length)];
  const atom=()=>one(["a","b","à","日","رم","व","-","\r","\u0085","\u2001","\t"," ","😃",
    "\ud800","\udfff","\ufeff","\u2028","一","a\u0301","e","OC::","1"]);
  const line=()=>Array.from({length:pick(12)},atom).join("");
  const record=()=>{
    const text=one([line(),line(),"Bah !","Oui !","O-\rui !","Ou i!","",line()]);
    return {text,rawText:(pick(3)?"":"## ")+text,isPage:!pick(15),ignore:!pick(11)};
  };
  const raw="Yes!";
  let matched=0,ambiguous=0,edits=0,all=0,direct=0;
  const equal=(a,b,where)=>{
    if(JSON.stringify(a)!==JSON.stringify(b))throw Error(where+" "+JSON.stringify([a,b]));
  };
  for(let trial=0;trial<trials;trial++){
    const lines=Array.from({length:2+pick(97)},record);
    const text=lines.map(r=>r.rawText).join("\n");
    state={text,lines,currentLineIndex:pick(lines.length+4)-2,currentTabId:trial%4};
    const tab=String(state.currentTabId);
    const n=1+pick(25);
    const source=Array.from({length:n},()=>{
      const v=one(lines);
      return {text:pick(4)?v.text:line(),source:pick(4)?"":v.text.replace(/\s+/g,"\r\n")};
    });
    const indexes=source.map(()=>one([null,undefined,undefined,pick(lines.length+3)-1,NaN,1.5]));
    const rows=source.map(v=>v.source||v.text);
    const bound=bindings.linkPastes(lines,state.currentLineIndex,rows,indexes);
    if(!bound||bound.length!==n)throw Error("Native path unavailable");
    const a=source.map(l=>({...l})),b=source.map(l=>({...l}));
    old.bindPaste(a,indexes);rust.bindPaste(b,indexes);
    equal(b,a,"paste "+trial);
    for(let i=0;i<n;i++){
      const expected=a[i].scriptLine?.at??-1;
      equal(bound[i],expected,"batch "+trial);
      if(expected>=0)matched++;
      all++;
    }
    const ref=one(lines);
    const oldAt=pick(lines.length);
    for(const key of [ref.rawText,"Oui !",line(),one(lines).rawText]){
      const link={tab:pick(5)?tab:"other",raw:key,at:oldAt,placed:key};
      const index=rust.indexOf(state,link);
      equal(Math.max(-1,index),old.indexOf(state,link),"move");
      if(index===-2)ambiguous++;
      if(index===oldAt)direct++;
      const layer={text:ref.text,kind:"text",scriptLine:link};
      equal(rust.candidate(layer,state,{}),old.candidate(layer,state,{}),"candidate");
    }
    const at=pick(lines.length),there=lines[at];
    const start=lines.slice(0,at).reduce((s,r)=>s+r.rawText.length+1,0);
    const value=text.slice(0,start)+raw+text.slice(start+there.rawText.length);
    active={text:there.text,kind:"text",locked:!pick(10),refuse:!pick(12)};
    if(!pick(3))active.scriptLine={tab,at,raw:there.rawText,placed:active.text};
    const doc={state:{layers:[active],activeIds:[1]}};
    const field={value,selectionStart:start+2};
    const left=old.correctionTarget(doc,state,field),right=rust.correctionTarget(doc,state,field);
    equal(left,right,"editing");
    if(right)edits++;
  }
  if(bindings.linkPastes([],NaN,["a"]))throw Error("invalid cursor");
  if(bindings.scriptMatch([{rawText:"a",text:42}],"a",1)!==undefined)throw Error("invalid row");
  return {all,matched,edits,ambiguous,direct};
}
test("Links after pastes, moved and changed lines, duplicated words and edits",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const trials=process.env.TYPER_LARGE_TESTS?4800:240;
  const r=await app.evaluate(cases,trials,60000);
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.all>trials*9&&r.matched>trials&&r.edits>trials/5&&r.ambiguous>0&&r.direct>0);
  const perf=await app.evaluate(benchmark);
  assert.ok(perf.total>11000);
  assert.deepEqual(app.problems,[]);
});
