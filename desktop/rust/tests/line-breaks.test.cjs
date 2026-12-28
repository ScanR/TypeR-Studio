"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const cases=require("./line-breaks.cjs");
test("Manual line breaks and graphemes",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("every row, cut, style identity and return matches the original algorithm",async t=>{
    const total=process.env.TYPER_LARGE_TESTS?5400:450;
    const r=await app.evaluate(cases,{total},150000);
    t.diagnostic(JSON.stringify(r));
    assert.deepEqual(r.errors,[]);
    // Recorded from the isolated Electron build on macOS and Linux.
    assert.equal(r.digest,total===450?
      "fe6ff4a9b9a238c89d8c4fd0784a8c28a8740588cfc0e63f77592a252baa2f73":
      "aa59b815a75957ed52ea278fafc0380cad67b36d7270fd81add960f1340bb3ec");
    assert.equal(r.counts.lineModel,total);
    assert.equal(r.counts.applyBreaks,r.comparisons);
    assert.ok(r.counts.graphemes>0);
  });
  await t.test("saved caret offsets follow the desktop editor across different ICU versions",async()=>{
    const r=await app.evaluate(async()=>{
      const D=TypeRDesktop;
      await D.layoutReady;
      const inputs=["ខ្មែរ","ស្អាត","ក្តី","မြန်မာ","ဝတ္ထု","्क","a्त","क्ष","🇯🇵","🧑🏽‍🚀","a\u0301🤝🏽ab","កម្ពុជារាជធានីភ្នំពេញ","ख्‍षि"];
      const values=inputs.map(text=>D.graphemes(text));
      const declined=[D.graphemes("a\ud800b"),D.graphemes("\udfff"),D.graphemes("x".repeat(1048577))].every(x=>x===undefined);
      return {values,declined};
    });
    assert.ok(r.declined);
    assert.deepEqual(r.values,[["ខ្មែ","រ"],["ស្អា","ត"],["ក្តី"],["မြ","န်","မ","ာ"],["ဝ","တ္ထု"],
      ["्","क"],["a्","त"],["क्ष"],["🇯🇵"],["🧑🏽‍🚀"],["á","🤝🏽","a","b"],
      ["ក","ម្ពុ","ជា","រា","ជ","ធា","នី","ភ្នំ","ពេ","ញ"],["ख्‍षि"]]);
  });
  await t.test("moving a break keeps the previous style on the separator, even after undo",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
      const doc=ops.newDocument({name:"Dialogues.psd",width:800,height:800,resolution:72,background:"#ffffff"});
      const text="a\u0301bc\u2026\u2026 on y va";
      const id=ops.newText(200,340,text).id;
      ops.setTextStyle([id],{syntheticItalic:true,syntheticBold:true},null,null,[0,3]);
      const layer=()=>doc.state.layers.find(l=>l.id===id);
      const initial=layer(),model=PS.lineModel(initial,doc);
      const orig=JSON.stringify(initial.params.layerText);
      const get=()=>{
        const l=layer();
        const lt=l.params.layerText;
        const {chars,breaks}=PS.lineModel(l,doc);
        const first=lt.textStyleRange[0];
        return {key:lt.textKey,style:first.textStyle.syntheticBold,end:first.to,
          cuts:l.cuts,words:chars.map(v=>v.ch).join(""),breaks};
      };
      ops.setLineBreaks(id,model,[1,4,6]);
      const before=get();
      ops.setLineBreaks(id,model,[2,6]);
      const after=get();
      ops.undo();const restore=JSON.stringify(get())===JSON.stringify(before);
      ops.undo();const base=JSON.stringify(layer().params.layerText)===orig;
      ops.redo();ops.redo();const again=JSON.stringify(get())===JSON.stringify(after);
      ops.closeDoc(doc);
      return {before,after,text,base,restore,again,native:typeof D.graphemes==="function"};
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.base&&report.restore&&report.again&&report.native);
    assert.ok(report.before.style&&report.before.end===5);
    assert.equal(report.before.key,"a\u0301-\rbc…\r…\ron y va");
    assert.equal(report.after.key,"a\u0301b-\rc……\ron y va");
    assert.equal(report.before.words,report.text);
    assert.equal(report.after.words,report.text);
    assert.deepEqual(report.before.breaks,[1,4,6]);
    assert.deepEqual(report.after.breaks,[2,6]);
  });
  await t.test("Point-text previews match fresh layouts and keep source styles independent",async()=>{
    const result=await app.evaluate(()=>{
      const D=TypeRDesktop,PS=TypeRPhotoshop,{ops}=PS;
      const doc=ops.newDocument({name:"Aperçus.psd",width:1237,height:1823,resolution:91,background:"#fff"});
      const id=ops.newText(151,379,"Écoute, il se passe quelque chose…  ici !").id;
      ops.setTextStyle([id],{syntheticItalic:true,syntheticBold:true},null,null,[2,16]);
      const base=doc.state.layers.find(l=>l.id===id);
      const source=JSON.stringify(base);
      const apply=D.applyBreaks;
      let count=0;
      try{
        for(const orientation of ["horizontal","vertical"])for(const rot of [false,true]){
          const layer={...base,params:structuredClone(base.params),rotated:rot,spin:rot?[.7,.64,-.6,.7]:null};
          layer.params.layerText.textShape=[{textType:"point",orientation}];
          const model=PS.lineModel(layer,doc);
          const before=JSON.stringify({params:layer.params,model});
          for(const breaks of [[],[3,9,12],[8,11],[4,6,9,12,18,31,37]]){
            D.applyBreaks=null;
            const expected=PS.layerWithBreaks(layer,doc,model,breaks);
            D.applyBreaks=apply;
            const result=PS.layerWithBreaks(layer,doc,model,breaks),lt=result.params.layerText;
            if(JSON.stringify(expected)!==JSON.stringify(result))throw Error("Layout changed for "+orientation+" "+breaks);
            lt.textStyleRange[0].textStyle.size=901;
            lt.paragraphStyleRange[0].to=-1;
            lt.textShape[0].orientation="test";
            lt.textClickPoint.horizontal=-271;
            if(JSON.stringify({params:layer.params,model})!==before)throw Error("Edited the source layer");
            count++;
          }
        }
      }finally{D.applyBreaks=apply;ops.closeDoc(doc);}
      return {count,stable:JSON.stringify(base)===source};
    });
    assert.deepEqual(result,{count:16,stable:true});
  });
  assert.deepEqual(app.problems,[]);
});
