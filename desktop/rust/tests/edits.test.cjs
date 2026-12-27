"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const benchmark=require("../benchmarks/edits.cjs");

async function evaluate(total){
  const PS=TypeRPhotoshop,D=TypeRDesktop;
  await D.layoutReady;
  const methods=["editText","replaceText","patchStyles","copyStyles"];
  const hooks=Object.fromEntries(methods.map(k=>[k,D[k]]));
  const off=Object.fromEntries(methods.map(k=>[k,null]));
  let seed=4144;
  const random=n=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>8)%n;
  const chars=["AA","A","é","a\u0301","𝐑","‍","来","ます","ש","✍️","\n","\r","\t"," ","ف","ك","🙂","\ud800","\udfff"];
  const sample=n=>Array.from({length:random(n)},()=>chars[random(chars.length)]).join("");
  const style=i=>{
    const s={size:12+(i%3),language:"ja",color:{red:34,green:12,blue:122},private:["keep",i%3]};
    if(i%3)s.autoKern=i%2?"optical":"manual";
    if(i%2)s.kerning=random(5)*12-24;
    return s;
  };
  const doc=(str,i)=>{
    const textStyleRange=[],paragraphStyleRange=[];
    const end=str.length+1;
    const pool=Array.from({length:7},(_,k)=>style(k));
    for(let n=0;n<3+random(15);n++){
      const a=random(end),b=random(end+8),p=pool[random(pool.length)];
      textStyleRange.push({from:Math.min(a,b),to:Math.max(a,b),textStyle:n%3?p:{...p}});
      paragraphStyleRange.push({from:a,to:Math.max(a,b),paragraphStyle:{alignment:a%2?"left":"right"},private:n});
    }
    if(i%9===0)for(const r of textStyleRange)r.textStyle.kerning=123;
    return {textKey:str,textStyleRange,paragraphStyleRange,custom:{i}};
  };
  const counts={},errors=[];
  const json=JSON.stringify;
  function check(name,a,b,i,extra){
    counts[name]=(counts[name]||0)+1;
    if(json(a)!==json(b)&&errors.length<3)errors.push({name,i,a:json(a)?.slice(0,300),b:json(b)?.slice(0,300),extra});
  }
  function plain(lt,hits,values){
    const l={...lt};
    for(let i=hits.length-1;i>=0;i--){
      const {start:a,end:b}=hits[i];
      const word=Array.isArray(values)?values[i]:values;
      const after=l.textKey.slice(0,a)+word+l.textKey.slice(b);
      l.textStyleRange=PS.rangesAfterEdit(l,after,[a,b]);
      const move=at=>at<=a?at:at<b?a+word.length:at+word.length-(b-a);
      l.paragraphStyleRange=l.paragraphStyleRange.map(r=>({...r,from:move(r.from),to:move(r.to)}));
      l.textKey=after;
    }
    return l;
  }
  function selected(lt,letters){
    const choose=(list,at)=>list.find(r=>at>=r.from&&at<r.to)||list.at(-1);
    const text=[],paras=[];let last;
    letters.forEach(({at},i)=>{
      const {textStyle}=choose(lt.textStyleRange,at);
      const para=choose(lt.paragraphStyleRange,at);
      if(text.length&&json(text.at(-1).textStyle)===json(textStyle))text.at(-1).to++;
      else text.push({from:i,to:i+1,textStyle});
      if(last===para)paras.at(-1).to++;
      else paras.push({...para,from:i,to:i+1});
      last=para;
    });
    return {text,paras};
  }
  const patch=s=>({...s,syntheticBold:true,size:s.size+13});
  function styling(lt,a,b){
    const out=[];
    const ranges=lt.textStyleRange;
    for(let i=0;i<lt.textKey.length;i++){
      const original=(ranges.find(r=>i>=r.from&&i<r.to)||ranges.at(-1)).textStyle;
      const textStyle=i>=a&&i<b?patch(original):original;
      if(out.length&&json(out.at(-1).textStyle)===json(textStyle))out.at(-1).to++;
      else out.push({from:i,to:i+1,textStyle});
    }
    if(!out.length)out.push({from:0,to:0,textStyle:ranges[0].textStyle});
    return out;
  }
  // Use the web editor's own correction rules as the oracle. Invoke the
  // real paragraph and style remapping code, and make the result of an
  // optional wrap predictable even on two different font installations.
  const source=await(await fetch("./lettering.js")).text();
  const start=source.indexOf("  function revised("),end=source.indexOf("  function corrected(",start);
  let wraps=0;
  if(start<0||end<=start)throw Error("Correction helper missing");
  const revised=Function("PS","host","textOf","window",source.slice(start,end)+"; return revised;")(
    {wrapWords:value=>{wraps++;return value.split(" ");}},
    {replaced:(layer,hits,values)=>({result:plain(layer.params.layerText,hits,values)})},
    layer=>layer.params.layerText.textKey,{});
  function corrections(lt,newText,i){
    const value={...lt,textShape:[{box:i%3===0}],orientation:i%5?"horizontal":"vertical"};
    const before=wraps;
    const expect=revised({params:{layerText:value}},{resolution:72},newText,{width:45,height:23}).result??null;
    const after=wraps;
    const got=D.reviseText(value,newText,s=>{wraps++;return s.replace(/ /g,"\r");});
    check("correction",expect,got,i,{before:value.textKey,newText});
    check("reflow",after-before,wraps-after,i,{before:value.textKey,newText});
    if(got?.paragraphStyleRange.length)got.paragraphStyleRange[0].private=-1;
  }
  let replacements=0;
  Object.assign(D,off);
  try{
    for(let i=0;i<total;i++){
      const before=i%11===0?"AAAAA":sample(37),lt=doc(before,i),saved=json(lt);
      const x=random(before.length+1),y=random(before.length+1),a=Math.min(x,y),b=Math.max(x,y);
      const change=sample(9),after=before.slice(0,a)+change+before.slice(b);
      let selection;
      if(i%3===0)selection=[a,b];
      if(i%3===1)selection=[0,Math.min(x,before.length)];
      const typed=hooks.editText(lt,after,selection);
      check("typing",PS.rangesAfterEdit(lt,after,selection),typed,i,{before,after,selection});
      const hits=[],words=[];
      for(let j=0;j<before.length;){
        j+=random(3);
        if(j>=before.length)break;
        const to=Math.min(before.length,j+1+random(4));
        hits.push({start:j,end:to});
        words.push(i%5?sample(5):"");
        j=to;
      }
      if(!hits.length){hits.push({start:a,end:b});words.push(change);}
      const value=i%2?words:i%7?change:"";
      replacements+=hits.length;
      const expected=plain(lt,hits,value);
      const changed=hooks.replaceText(lt,hits,value);
      check("bulk",expected,changed,i,{before,affected:hits.length});
      corrections(lt,after,i);
      if(i%3===0)corrections(lt,before.replace(/\s+/gu," ").replace(/[aA]/g,"cinq"),i);
      if(before.length){
        const pick=Array.from({length:1+random(18)},()=>({at:random(before.length)}));
        check("split",selected(lt,pick),hooks.copyStyles(lt,pick),i);
      }
      check("format",styling(lt,a,b),hooks.patchStyles(lt,[a,b],patch),i);
      if(typed)typed[0].textStyle.color.red=224;
      if(changed)changed.textStyleRange[0].textStyle.private[0]="Modified";
      check("independent",saved,json(lt),i);
    }
  }finally{Object.assign(D,hooks);}
  return {counts,replacements,errors};
}
test("Styled text updates and replacement",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("UTF-16 selections, overlapping runs and manual kerning use the web editor's priorities",async t=>{
    const n=process.env.TYPER_LARGE_TESTS?6800:800;
    const r=await app.evaluate(evaluate,n,120000);
    t.diagnostic(JSON.stringify(r));
    assert.deepEqual(r.errors,[]);
    assert.equal(r.counts.bulk,n);
    assert.equal(r.counts.correction,n+Math.ceil(n/3));
    assert.ok(r.counts.split>n*.90);
  });
  await t.test("interactive editing and 124 simultaneous replacements",async t=>{
    const r=await app.evaluate(benchmark,null,60000);
    t.diagnostic(JSON.stringify(r));
    assert.deepEqual([r.length,r.count,r.hash],[8183,124,"8580263c"]);
  });
  await t.test("the editor keeps bold, italic and tracking on split text, Undo and Redo",async t=>{
    const report=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop;
      const keys=["editText","patchStyles","copyStyles"];
      const hooks=Object.fromEntries(keys.map(k=>[k,D[k]])),calls={};
      const snapshot=(doc)=>doc.state.layers.filter(l=>l.kind==="text").map(l=>{
        const {textKey,textStyleRange,paragraphStyleRange}=l.params.layerText;
        return {textKey,textStyleRange,paragraphStyleRange};
      });
      const snapshots=[];
      for(const native of [false,true]){
        for(const k of keys)D[k]=native?(...args)=>{
          const value=hooks[k](...args);
          if(value)calls[k]=(calls[k]||0)+1;
          return value;
        }:undefined;
        const doc=ops.newDocument({name:"Captions.psd",width:540,height:620,resolution:72,background:"#ffffff"});
        const id=ops.newText(170,170,"AAA\rOne Two\rThree").id;
        ops.setTextStyle([id],{syntheticBold:true},null,null,[0,1]);
        ops.setTextStyle([id],{syntheticItalic:true,tracking:84},null,null,[4,7]);
        ops.setTextStyle([id],s=>({size:s.size*1.21}),null,null,[8,11]);
        const before=snapshot(doc);
        ops.setText(id,"AA\rOne Two\rThree",undefined,[0,1]);
        const after=snapshot(doc);
        ops.splitText(id,3,10);
        const split=snapshot(doc);
        ops.undo();const undo=snapshot(doc);
        ops.redo();const redo=snapshot(doc);
        snapshots.push({before,after,split,undo,redo});
        ops.closeDoc(doc);
      }
      Object.assign(D,hooks);
      const [old,now]=snapshots;
      const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
      return {calls,equal:same(old,now),undo:same(now.after,now.undo),redo:same(now.split,now.redo),
        bold:!!now.after[0].textStyleRange[0].textStyle.syntheticBold,split:now.split.map(l=>l.textKey)};
    });
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.calls.editText>=1&&report.calls.patchStyles>=3&&report.calls.copyStyles>=3);
    assert.ok(report.equal&&report.undo&&report.redo&&!report.bold&&report.split.length>=2);
  });
  await t.test("long chapters keep their markers and split UTF-16 code units",async t=>{
    const r=await app.evaluate(large=>{
      const D=TypeRDesktop,n=large?65536:4096;
      const textKey="Saku\uD800\rA\uDC00".repeat(n);
      const lt={textKey,textStyleRange:[{from:0,to:textKey.length,textStyle:{size:20}}],
        paragraphStyleRange:Array.from({length:n},(_,i)=>({from:i*8,to:i*8+8,paragraphStyle:{alignment:"left"}}))};
      const hits=Array.from({length:n},(_,i)=>({start:i*8,end:i*8+4}));
      const output=D.replaceText(lt,hits,"🖋");
      const exact=output.textKey==="🖋\uD800\rA\uDC00".repeat(n)&&
        output.paragraphStyleRange.every(({from,to},i)=>from===i*6&&to===i*6+6);
      const huge={...lt,textKey:"z".repeat(1048577)};
      const guards=[D.editText(huge,"z"),D.replaceText(lt,[{start:1,end:3},{start:2,end:4}],"a"),
        D.replaceText(lt,[{start:0,end:2}],[]),D.replaceText(lt,[{start:2,end:7}],"b".repeat(1048577)),
        D.patchStyles(lt,[NaN,1],()=>null),D.copyStyles(lt,[{at:-1}])];
      return {length:output.textStyleRange[0].to,n,exact,declined:guards.filter(v=>v===undefined).length};
    },!!process.env.TYPER_LARGE_TESTS);
    t.diagnostic(JSON.stringify(r));
    assert.equal(r.declined,6);
    assert.equal(r.length,6*r.n);
    assert.ok(r.exact);
  });
  assert.deepEqual(app.problems,[]);
});
