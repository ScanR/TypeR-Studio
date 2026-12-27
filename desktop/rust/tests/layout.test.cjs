"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const paragraphs=require("./paragraph-fixture.cjs");
test("Paragraphs, dictionary hyphenation, caret boxes and line balance",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const read=f=>fs.readFileSync(path.resolve(__dirname,"../../../web",f),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),read("photoshop.js").replace("window.TypeRPhotoshop = {",
    "window.compareText={wrapRuns,levelsOf,showOrder,bidiBoxesOf,measureRuns,showInOrder};window.TypeRPhotoshop = {"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const fixture=paragraphs();
  await app.evaluate("window.paragraphs=("+paragraphs+")();true");
  await app.evaluate(async()=>{
    await Promise.all(["en","fr","de","it","ru","tr"].map(l=>TypeRHyphenation.load(l)));
    await TypeRFonts.ready(["WildjessNormal"]);
    await document.fonts.ready;
    if(!await TypeRDesktop.layoutReady)throw Error("Layout engine failed");
  });
  const samples=process.env.TYPER_LARGE_TESTS?60:17;
  for(let i=0;i<fixture.examples.length;i++){
    await t.test("Line widths, tabs and language "+i,async()=>{
      const diff=await app.evaluate(({i,samples})=>{
        const {wrapRuns}=window.compareText;
        const old=TypeRDesktop.layout;
        let calls=0;
        const native={...old,wrap(...args){
          const rows=old.wrap(...args);
          if(rows)calls++;
          return rows;
        }};
        const result=rows=>rows.map(line=>[!!line.bare,!!line.hyphenated,line.map(run=>[run.text,run.style.size,run.style.horizontalScale,!!run.vertical])]);
        try{
          for(let index=0;index<samples;index++){
            const p=paragraphs.each(i,index);
            const draw=()=>result(wrapRuns(p.rows,p.width,p.resolution,p.rules,p.hanging,p.indent,p.flow));
            TypeRDesktop.layout=null;const a=draw();
            TypeRDesktop.layout=native;const b=draw();
            if(JSON.stringify(a)!==JSON.stringify(b))return {index,width:p.width,a,b};
          }
        }finally{TypeRDesktop.layout=old;}
        if(calls!==(paragraphs.examples[i][1]?samples:0))throw Error("Unexercised line wrappers "+calls);
        return null;
      },{i,samples},90000);
      assert.equal(diff,null,JSON.stringify(diff)?.slice(0,500));
    });
  }
  for(const rtl of [false,true])await t.test("Bidi order, mark positions, joining and caret boxes, rtl "+rtl,async()=>{
    const report=await app.evaluate(rtl=>{
      const {levelsOf,showOrder,bidiBoxesOf,measureRuns,showInOrder}=window.compareText;
      const previous=TypeRDesktop.layout;
      let calls=0;
      const native={...previous,boxes(...args){const result=previous.boxes(...args);if(result)calls++;return result;}};
      try{
        for(let i=0;i<paragraphs.examples.length;i++)for(const j of [1,2,4,8]){
          const {text,rows}=paragraphs.each(i,j);
          if(!text)continue;
          const read=()=>{
            const levels=levelsOf(text,rtl),order=showOrder(levels);
            const m=showInOrder(measureRuns(rows,72),rtl,1.35);
            const line={m,x:42};
            const xs=m.placed.map(p=>[p.x,p.w]);
            return {levels,order,xs,boxes:m.bidi?bidiBoxesOf(line,rtl):[]};
          };
          TypeRDesktop.layout=null;const a=read();
          TypeRDesktop.layout=native;const b=read();
          for(const k of Object.keys(a)){
            if(JSON.stringify(a[k])!==JSON.stringify(b[k])){
              const at=a[k].findIndex((v,i)=>JSON.stringify(v)!==JSON.stringify(b[k][i]));
              return {i,j,k,at,a:a[k][at],b:b[k][at]};
            }
          }
        }
      }finally{TypeRDesktop.layout=previous;}
      if(!calls)throw Error("No bidirectional cursor calls");
      return null;
    },rtl);
    assert.equal(report,null,JSON.stringify(report));
  });
  await t.test("The automatic row meter uses complete graphemes and honors separate styles",async()=>{
    const report=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,doc={resolution:144};
      const segmenter=new Intl.Segmenter(undefined,{granularity:"grapheme"});
      let checked=0;
      for(let i=0;i<paragraphs.examples.length;i++)for(let j of [0,1,3,5,9,10,13,21]){
        const {rows,text}=paragraphs.each(i,j);
        const style=rows[0].style;
        const chars=Array.from(segmenter.segment(text),({segment})=>({ch:segment,style}));
        const measure=PS.lineMeter(chars,doc);
        if(!measure){
          if(text&&!text.includes("\t"))throw Error("Unexpected fallback "+text);
          continue;
        }
        for(let l=0;l<chars.length;l+=5)for(let r=l;r<=chars.length;r+=8){
          const a=measure(l,r),b=PS.lineWidth(chars.slice(l,r),doc);
          if(a!==b)return {i,j,l,r,a,b};
          checked++;
        }
        const mixed=chars.concat({style:{...style,size:13},ch:"b"});
        if(PS.lineMeter(mixed,doc)||PS.lineMeter([{ch:"X",style,vertical:true}],doc))throw Error("Expected mixed fallback");
      }
      return {checked};
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.checked>1000);
  });
  const js=read("breaks.js").split("const balanced = (total) => {")[1].split("/* -------------------------------- gestures")[0].trim();
  const routine="(function(model,PS,app,allGaps,total){"+js.slice(0,js.lastIndexOf("};"))+"})";
  await app.evaluate("window.balanceRoutine="+routine+";true");
  await t.test("Match the original balanced lines and measure no pair twice",async()=>{
    const data=await app.evaluate(()=>{
      const previous=TypeRDesktop.layout;
      let nativeCalls=0,webCalls=0,applied=0;
      let seed=413;
      const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24)/256;
      try{
        for(let i=0;i<110;i++){
          const n=2+Math.floor(random()*28);
          const total=2+Math.floor(random()*n);
          const units=Array.from({length:n},()=>({ch:"a",w:Math.floor(random()*15)+.25}));
          const gaps=()=>Array.from({length:n-1},(_,i)=>i+1);
          const ps={lineWidth(slice){
            if(TypeRDesktop.layout)nativeCalls++;else webCalls++;
            return slice.reduce((sum,c)=>sum+c.w,0);
          }};
          const read=()=>balanceRoutine({chars:units},ps,{},gaps,total);
          TypeRDesktop.layout=null;const expected=read();
          TypeRDesktop.layout={...previous,balance(...args){
            const result=previous.balance(...args);if(result)applied++;return result;
          }};
          const actual=read();
          if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error(JSON.stringify({total,n,actual,expected}));
        }
      }finally{TypeRDesktop.layout=previous;}
      return {nativeCalls,webCalls,applied};
    });
    t.diagnostic(JSON.stringify(data));
    assert.equal(data.applied,110);
    assert.ok(data.nativeCalls<data.webCalls);
  });
  assert.deepEqual(app.problems,[]);
});
