"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Vertical dialogue is ready to export on the first frame",{skip:process.platform==="win32"},async t=>{
  const work=workspace(),fresh=workspace(),target=path.join(work.profile,"Colonne.psd");
  let app=await launch(work);
  t.after(async()=>{try{if(app)await app.close();}finally{work.remove();fresh.remove();}});
  const cjk=process.platform==="linux"?["NotoSansCJKjp-Regular","NotoSansCJKsc-Regular"]:["HiraginoSans-W3","PingFangSC-Regular"];
  const have=await app.evaluate(async namesToCheck=>{
    const names=(await window.queryLocalFonts()).map(f=>f.postscriptName);
    return namesToCheck.every(n=>names.includes(n));
  },cjk);
  if(!have){t.skip("The test machine has no matching CJK faces");return;}
  const prepare=async ([jp,sc])=>{
    const PS=TypeRPhotoshop,{ops}=PS;
    const doc=ops.newDocument({name:"Colonne",width:800,height:960,resolution:72,background:"#ffffff"});
    const base=ops.newText(200,100,"A");
    const result=[];
    const layers=[
      ["WildjessNormal","Wildjess","Normal","japaneseLanguage","「海と雪」っ、月12歳。"],
      [sc,sc==="PingFangSC-Regular"?"PingFang SC":"Noto Sans CJK SC","Regular","simplifiedChineseLanguage","月亮。昨日11点"],
      [jp,...(jp==="HiraginoSans-W3"?["Hiragino Sans","W3"]:["Noto Sans CJK JP","Regular"]),"japaneseLanguage","待って……（誰）"]
    ].map(([fontPostScriptName,fontName,fontStyleName,textLanguage,textKey],i)=>{
      const l=structuredClone(base);
      l.name="T"+i;l.id=PS.newId();
      const lt=l.params.layerText;
      lt.textKey=textKey;
      lt.textStyleRange[0].to=textKey.length+1;
      lt.paragraphStyleRange[0].to=textKey.length+1;
      lt.paragraphStyleRange[0].paragraphStyle.alignment="left";
      lt.textClickPoint={horizontal:80-i*25,vertical:10};
      lt.textShape=[{textType:"point",orientation:"vertical"}];
      Object.assign(lt.textStyleRange[0].textStyle,{size:49,impliedFontSize:49,fontPostScriptName,fontName,fontStyleName,
          textLanguage,baselineDirection:"normal"});
      return l;
    });
    const describe=l=>{
      const m=PS.layoutLayer(l,doc).relative.lines[0].m;
      return [m.advance,m.ascent,m.descent,m.inkLeft,m.inkRight,m.placed.length];
    };
    const selected=layers.slice(0,1);
    await TypeRFonts.ready(["WildjessNormal"],selected);
    const first=describe(layers[0]);
    const alt=TypeRFonts.get(jp),latin=TypeRFonts.get("WildjessNormal");
    const fallback=TypeRDesktop.measureGlyphs(latin,{},"」「",1024,0,true,false,"ja");
    result.push([!!alt?.ink,!!alt?.ready,jp==="HiraginoSans-W3"?!!TypeRDesktop.ideographFamily(latin,"ja"):Math.abs(fallback?.width-1536)<.01]);
    result.push(first);
    await TypeRFonts.ready([sc,jp],layers);
    ops.setLayers([doc.state.layers[0],...layers],"New",{activeIds:[layers[0].id]});
    result.push(layers.map(l=>!!TypeRFonts.verticalOf(TypeRFonts.resolve(l.params.layerText.textStyleRange[0].textStyle))));
    const w=await (await showSaveFilePicker()).createWritable();
    await w.write(await TypeRPSD.write(doc,"Colonne.psd"));await w.close();
    result.push(layers.map(describe));
    ops.closeDoc(doc);
    return result;
  };
  await app.pick(target);
  const [available,first,variants,measured]=await app.evaluate(prepare,cjk,60000);
  assert.deepEqual(available,[true,true,true]);
  assert.deepEqual(variants,[true,true,true]);
  assert.ok(first[3]>25&&first[5]>5);
  assert.deepEqual(measured[0],first);
  assert.ok(fs.statSync(target).size>5000);
  assert.deepEqual(app.problems,[]);
  await app.close();app=null;
  app=await launch(fresh);
  await app.pick(target);
  const reopened=await app.evaluate(async()=>{
    const [handle]=await showOpenFilePicker(),file=await handle.getFile();
    const psd=await TypeRPSD.read(await file.arrayBuffer(),file.name,file);
    const layers=psd.layers.filter(l=>l.kind==="text").sort((a,b)=>a.name.localeCompare(b.name));
    const describe=l=>{
      const m=TypeRPhotoshop.layoutLayer(l,psd).relative.lines[0].m;
      return [m.advance,m.ascent,m.descent,m.inkLeft,m.inkRight,m.placed.length];
    };
    const now=layers.map(describe);
    const ready=layers.map(l=>!!TypeRFonts.verticalOf(TypeRFonts.resolve(l.params.layerText.textStyleRange[0].textStyle)));
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return {now,ready,later:layers.map(describe)};
  },null,60000);
  assert.deepEqual(reopened.ready,[true,true,true]);
  assert.deepEqual(reopened.now,reopened.later);
  for(const [i,row]of reopened.now.entries())for(const [k,v]of row.entries()){
    assert.ok(Math.abs(v-measured[i][k])<.001,JSON.stringify({i,k,measured,reopened}));
  }
  assert.deepEqual(app.problems,[]);
});
test("Cold CJK paste retains the same advances and ink edges as the loaded system face",{skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const samples=await app.evaluate(async function paste(){
 const D=TypeRDesktop,F=TypeRFonts;
 const samples=[
   ["PingFangSC-Regular","fr","?イウエオです?!","ABCD何番ですか","こんにちは、月","今天天气不错"],
   ["PingFangTC-Regular","zh-Hant","這才是開始","月下溪流","關於今天","空山鳥語"],
   ["HiraginoSans-W3","ja","空と雲。","昨日、二月。","今ここに","手の中に！"],
   ["AppleSDGothicNeo-Regular","ko","여기는 어디야","저는 오늘","같이 가요","괜찮아요"],
 ];
 const cold=[],warm=[],immediate=[];
 const font=F.get("WildjessNormal");
 await F.useInstalled();
 const capture=(where,active)=>{
   for(const [name,lang,...texts]of samples){
     if(!F.get(name))continue;
     if(!active&&F.get(name).ready)throw Error("Expected cold face");
     D.textSample(texts.join("\r"));
     const start=performance.now();
     for(const text of texts){
       const m=D.measureGlyphs(font,{},text,38,0,false,false,lang);
       if(!m)throw Error("Missing "+name+" "+text);
       where.push([name,text,m.width,m.actualBoundingBoxLeft,m.actualBoundingBoxRight,m.actualBoundingBoxAscent,m.actualBoundingBoxDescent]);
     }
     if(!active)immediate.push([name,performance.now()-start]);
   }
 };
 capture(cold,false);
 await F.ready(samples.map(s=>s[0]).filter(n=>F.get(n)));
 capture(warm,true);
 return {cold,warm,immediate};
});
  if(samples.cold.length===0){t.skip("No matching CJK faces");return;}
  assert.deepEqual(samples.cold,samples.warm);
  t.diagnostic(JSON.stringify({pairs:samples.cold.length,times:samples.immediate}));
  assert.deepEqual(app.problems,[]);
});
