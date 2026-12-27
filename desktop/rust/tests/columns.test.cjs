"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Vertical dialogue is ready to export on the first frame",{skip:process.platform!=="darwin"},async t=>{
  const work=workspace(),fresh=workspace(),target=path.join(work.profile,"Colonne.psd");
  let app=await launch(work);
  t.after(async()=>{try{if(app)await app.close();}finally{work.remove();fresh.remove();}});
  const have=await app.evaluate(async()=>{
    const names=(await window.queryLocalFonts()).map(f=>f.postscriptName);
    return ["HiraginoSans-W3","PingFangSC-Regular"].every(n=>names.includes(n));
  });
  if(!have){t.skip("The test machine has no matching CJK faces");return;}
  const prepare=async()=>{
    const PS=TypeRPhotoshop,{ops}=PS;
    const doc=ops.newDocument({name:"Colonne",width:800,height:960,resolution:72,background:"#ffffff"});
    const base=ops.newText(200,100,"A");
    const result=[];
    const layers=[
      ["WildjessNormal","Wildjess","Normal","japaneseLanguage","「海と雪」っ、月12歳。"],
      ["PingFangSC-Regular","PingFang SC","Regular","simplifiedChineseLanguage","月亮。昨日11点"],
      ["HiraginoSans-W3","Hiragino Sans","W3","japaneseLanguage","待って……（誰）"]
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
    const alt=TypeRFonts.get("HiraginoSans-W3");
    result.push([!!alt?.ink,!!alt?.ready,!!TypeRDesktop.ideographFamily(TypeRFonts.get("WildjessNormal"),"ja")]);
    result.push(first);
    await TypeRFonts.ready(["PingFangSC-Regular","HiraginoSans-W3"],layers);
    ops.setLayers([doc.state.layers[0],...layers],"New",{activeIds:[layers[0].id]});
    result.push(layers.map(l=>!!TypeRFonts.verticalOf(TypeRFonts.resolve(l.params.layerText.textStyleRange[0].textStyle))));
    const w=await (await showSaveFilePicker()).createWritable();
    await w.write(await TypeRPSD.write(doc,"Colonne.psd"));await w.close();
    result.push(layers.map(describe));
    ops.closeDoc(doc);
    return result;
  };
  await app.pick(target);
  const [available,first,variants,measured]=await app.evaluate(prepare,null,60000);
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
