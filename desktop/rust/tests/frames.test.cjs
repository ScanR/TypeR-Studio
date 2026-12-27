"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const frames=require("../benchmarks/frames.cjs");
const code=frames.toString().split("async function frames(){")[1].split('  const input=')[0]+
  "return helper;";

async function cases({code,total}){
  const PS=TypeRPhotoshop,D=TypeRDesktop;
  await D.layoutReady;
  const h=await (new Function("return (async()=>{"+code+"})()"))();
  const names=["boxScale","lineStyles","unwrapLines"],hooks=Object.fromEntries(names.map(k=>[k,D[k]]));
  const off=Object.fromEntries(names.map(k=>[k,null])),counts={},errors=[];
  let seed=38381268;
  function pick(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)%n;}
  const pieces=["","suis-","il","quelque","tra-","vail","フ","-","--","語","ไม่","กข","ខ្មែ","ヶ","同","。","「",
    "🖋","…!","\r","\n","\r\n","ʦ","#","I","İ","ß","-chan","san","lui","tête","Ryou-","あい","𠮷",
    "\ud800","\udfff","Saku","Coucou","i̇","ΓΣ","𔘀","լյ","tên","xả","bien","\t"," ","\ufeff","\u0085"," "];
  const sample=n=>Array.from({length:pick(n)},()=>pieces[pick(pieces.length)]).join("");
  const pool=Array.from({length:18},(_,i)=>({size:i%5?2.45*i:-i,impliedFontSize:i%4?undefined:i*3.11,
    fontPostScriptName:"Test",extra:[i],color:{red:88,green:12,blue:122}}));
  const style=()=>{const s=pool[pick(pool.length)];return pick(3)?s:{...s};};
  const fixed=[
    ["Cet im-\rprobable ami.","cet improbable ami."],["Ryou-\rchan",""],["Peut-\ril",""],["合\r成\rす\rる","合 成する"],
    ["co-\ropé-\rrer","coopérer"],["suis-\rje","suis-je"],["Là-\rbas !","là-bas !"],["「\r𠮷あ\rい」","「𠮷あい」"],
    ["a-\rb-\rc","abc"],["Saku-\rSan ＡＡ",""],["A-\rB","AB A-B"],["A-\rB","AB"],
    ["aa-\rbbb","aa-bbb"],["ค\rน","คน"],["ri-\rne","ri-ne"],["-\r\r","-"],["\r-\r\r\r\r","-"],["",""]
  ];
  const layer=textKey=>{
    const n=textKey.length+8;
    const textStyleRange=Array.from({length:1+pick(24)},()=>{
      const a=pick(n)-4,b=pick(n)-4;
      return {from:Math.min(a,b),to:Math.max(a,b),textStyle:style()};
    });
    return {textKey,textStyleRange,paragraphStyleRange:[{from:0,to:textKey.length},{from:3,to:10}],meta:true};
  };
  const enabled={};
  for(const name of names)enabled[name]=(...args)=>{
    const value=hooks[name](...args);
    if(value!==undefined)counts[name]=(counts[name]||0)+1;
    return value;
  };
  let sameObjects=true,separate=true;
  const read=(toggle,a,b,source,rows)=>{
    Object.assign(D,toggle);
    const unwrapped={...a,paragraphStyleRange:structuredClone(a.paragraphStyleRange)};
    const value=h.sizeRatio(a,b);
    h.unwrapText(unwrapped,source);
    const result=h.rangesOfLines(rows,pool[0]);
    const poolOf=new Set(a.textStyleRange.map(r=>r.textStyle));
    if(unwrapped.textStyleRange.some(r=>!poolOf.has(r.textStyle)))sameObjects=false;
    const references=rows.flatMap(row=>row.runs.map(r=>r.style)).concat(pool[0]);
    if(result.some(r=>references.includes(r.textStyle)||
      references.some(s=>s.extra===r.textStyle.extra)))separate=false;
    return JSON.stringify([value,unwrapped,result]);
  };
  try{
    for(let i=0;i<total;i++){
      const [text,source]=fixed[i]||[Array.from({length:pick(9)},()=>sample(12)).join("\r"),i%4?sample(24):null];
      const a=layer(text),b=layer(i%2?a.textKey:sample(28));
      const rows=Array.from({length:pick(11)},()=>({runs:Array.from({length:pick(7)},()=>({style:style(),text:sample(9)}))}));
      const old=read(off,a,b,source,rows),now=read(enabled,a,b,source,rows);
      if(old!==now&&errors.length<3){
        let at=0;while(old[at]===now[at])at++;
        errors.push({i,text,source,at,expected:old.slice(at,at+80),actual:now.slice(at,at+80)});
      }
    }
  }finally{Object.assign(D,hooks);}
  return {counts,sameObjects,separate,errors};
}
async function editor(){
  const PS=TypeRPhotoshop,D=TypeRDesktop,{ops,app}=PS;
  const names=["boxScale","lineStyles","unwrapLines"],hooks=Object.fromEntries(names.map(k=>[k,D[k]]));
  const old=app.textDefaults.boxFollowsSize,calls={};
  const run=(vertical,native)=>{
    for(const k of names)D[k]=native?(...args)=>{
      const value=hooks[k](...args);
      if(value!==undefined)calls[k]=(calls[k]||0)+1;
      return value;
    }:null;
    const doc=ops.newDocument({name:"Dialogue.psd",width:1440,height:1440,resolution:72,background:"#ffffff"});
    const text="Ce sou-\rvenir de toi\rme suffit.\rTu es là ?";
    const id=ops.newText(200,340,text).id;
    const layer=()=>doc.state.layers.find(l=>l.id===id);
    const state=()=>JSON.stringify(layer().params.layerText);
    ops.setTextStyle([id],{size:25.5},null,null,[2,22]);
    ops.setTextStyle([id],{syntheticItalic:true,syntheticBold:true},null,null,[0,3]);
    if(vertical)ops.setTextOrientation([id],"vertical");
    const source="Ce souvenir de toi me suffit. Tu es là ?";
    ops.setTextFrame({...layer(),source,manualBreaks:false},{left:200,top:200,width:160,height:170,autoHeight:false});
    const frame=state(),before=layer().params.layerText.textShape[0].box.width;
    app.textDefaults.boxFollowsSize=true;
    ops.setTextStyle([id],s=>({size:1.75*s.size}),null,null,[1,31]);
    const size=state(),after=layer().params.layerText.textShape[0].box.width;
    ops.convertText(id);
    const point=state();
    ops.undo();const undo=state();
    ops.redo();const redo=state();
    ops.closeDoc(doc);
    return {before,after,frame,size,point,undo,redo};
  };
  try{
    return [false,true].map(v=>{
      const a=run(v,false),b=run(v,true);
      return {vertical:v,before:b.before,after:b.after,same:JSON.stringify(a)===JSON.stringify(b),
        undo:b.undo===b.size,redo:b.redo===b.point,first:JSON.parse(b.frame).textKey,
        last:JSON.parse(b.point).textKey,calls};
    });
  }finally{Object.assign(D,hooks);app.textDefaults.boxFollowsSize=old;}
}

test("Scaling and converting styled text frames",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("the style map and every discretionary break match the web editor",async t=>{
    const total=process.env.TYPER_LARGE_TESTS?4800:520;
    const got=await app.evaluate(cases,{code,total},100000);
    t.diagnostic(JSON.stringify(got));
    assert.deepEqual(got.errors,[]);
    assert.ok(got.separate&&got.sameObjects);
    for(const k of ["boxScale","lineStyles","unwrapLines"])assert.equal(got.counts[k],total);
  });
  await t.test("horizontal and vertical frames resize, convert, undo and redo with no lost text",async t=>{
    const results=await app.evaluate(editor);
    t.diagnostic(JSON.stringify(results));
    for(const r of results){
      assert.ok(r.same&&r.before<r.after&&r.undo&&r.redo);
      assert.equal(r.first,"Ce souvenir de toi me suffit. Tu es là ?");
      assert.equal(r.last.replace(/\s+/g,""),r.first.replace(/\s+/g,""));
      for(const k of ["boxScale","lineStyles","unwrapLines"])assert.ok(r.calls[k]>=2);
    }
  });
  assert.deepEqual(app.problems,[]);
});
