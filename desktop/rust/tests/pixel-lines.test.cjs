"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Find the original lines of a saved Photoshop type layer",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const original=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),original.replace("window.TypeRPhotoshop = {",
    "window.importText={readPixelLines,measureRuns,wrappedLines,placedLines,splitLines,SAME_LINES,lineStops,hyphenRulesOf,hyphenated,sliceRuns,sizePxOf,photoshopLines,fitOf};window.TypeRPhotoshop = {"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const large=!!process.env.TYPER_LARGE_TESTS;
  await app.evaluate(async()=>{
    await Promise.all(["en","fr"].map(k=>TypeRHyphenation.load(k)));
    await TypeRFonts.ready(["WildjessNormal"]);
    await document.fonts.ready;
    const PS=TypeRPhotoshop,D=TypeRDesktop,I=importText,{ops}=PS;
    const doc=ops.newDocument({name:"Typography",width:2400,height:3500,resolution:72,background:"#fff"});
    const sample=ops.newText(200,100,"T");
    window.recoverFixture=index=>{
      const texts=[
        "NOUS SOMMES DEVANT LA PORTE DEPUIS UNE HEURE ET PERSONNE NE RÉPOND.",
        "MON NOM EST\\r\\nSUR LA LISTE,\\nNON ?",
        "LES GRANDS VOYAGEURS NE REVIENNENT JAMAIS TOUT À FAIT LES MÊMES",
        "Il ne manquait qu'une petite étincelle pour embraser la pièce.",
        "Deux  fois   trois    font six, pas cinq.\\r\\rTrès bien...",
        "A bright  moon shone over the ruined city as the trains left the station.",
        "L'apparition extraordinaire de cette magnifique bibliothèque n'était pas annoncée.",
        "Ill will ill will   little Willie another week of work?",
        "ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN",
        "A \\t DAY LIKE\\t THAT \\tNEVER ENDS",
      ];
      const text=texts[index%texts.length].replaceAll("\\r","\r").replaceAll("\\n","\n").replaceAll("\\t","\t");
      const size=12+index%17,lead=1.3*size;
      const style={...sample.params.layerText.textStyleRange[0].textStyle,
        fontPostScriptName:"WildjessNormal",fontName:"Wildjess",fontStyleName:"Normal",
        size,impliedFontSize:size,tracking:0,horizontalScale:100,verticalScale:90+index%17,autoKern:"opticalKern",
        autoLeading:false,leading:lead,ligature:true,fontCaps:"normal",syntheticItalic:false,syntheticBold:false,
        language:index%2===0?"standardFrenchLanguage":"englishLanguage"};
      const middle=Math.floor(text.length/2);
      const lt={...sample.params.layerText,textKey:text,
        textStyleRange:[{from:0,to:middle,textStyle:style},{from:middle,to:text.length,textStyle:{...style,tracking:35}}],
        paragraphStyleRange:[{from:0,to:text.length,paragraphStyle:{alignment:["left","center","right"][index%3],hyphenate:true}}],
        textShape:[{textType:"box",box:{width:127+index%74,height:1180}}]};
      const expected=I.wrappedLines(lt,72);
      const layout=I.placedLines(lt,72,expected);
      const first=layout.lines[0].baseline;
      const actual=I.wrappedLines({...lt,textShape:[{textType:"box",box:{width:index%5===0?127+index%74:68+(index*37)%175,height:1180}}]},72);
      const image=PS.newCanvas(512,Math.ceil(first+lead*(actual.length+1)));
      const c=image.getContext("2d",{willReadFrequently:true});
      const dx=(index%9)-.2,dy=(index%7)-.3;
      c.globalAlpha=24/255;c.fillRect(0,0,image.width,image.height);
      c.globalAlpha=1;
      for(let k=0;k<actual.length;k++){
        if(!actual[k].length)continue;
        const text=actual[k].map(r=>r.text).join("").replace(/[ \t]+$/,"");
        const m=I.measureRuns(I.sliceRuns(actual[k],0,text.length),72);
        const width=m.inkRight-m.inkLeft;
        if(!Number.isFinite(width))continue;
        const y=Math.round(first+k*lead-size*.45-dy);
        c.fillRect(26+(k*37+index)%64,y,Math.round(width)+(index%4===0?3:0),Math.max(1,Math.floor(size/4)));
      }
      if(index%13===0)c.clearRect(0,0,image.width,image.height);
      const old=D.layout,scan=D.inkRows;
      let hits=0,searches=0;
      const capture=()=>{
        const result=I.readPixelLines(lt,layout,image,dx,dy,72);
        if(!result)return {type:"absent"};
        if(result===I.SAME_LINES)return {type:"same"};
        const lines=result.layout.lines.map(l=>[l.x,l.baseline,l.m.advance,l.m.inkLeft,l.m.inkRight]);
        return {type:"found",lines,text:result.lines.map(row=>row.map(r=>r.text).join(""))};
      };
      try{
        D.layout={...old,recover:null};D.inkRows=null;
        const plain=capture();
        D.layout={...old,recover(...args){searches++;return old.recover(...args);}};
        D.inkRows=(...args)=>{hits++;return scan(...args);};
        const rust=capture();
        if(JSON.stringify(plain)!==JSON.stringify(rust))throw Error("Changed "+index+" "+JSON.stringify([plain,rust]).slice(0,550));
        if(!hits)throw Error("Did not scan ink");
        return {type:rust.type,searches,hits};
      }finally{D.layout=old;D.inkRows=scan;}
    };
  });
  const result={hits:0,searches:0,same:0,absent:0,found:0};
  for(let i=0;i<17;i++)await t.test("Recovered imported paragraph "+i,async()=>{
    const rows=await app.evaluate(({i,large})=>Array.from({length:large?16:4},(_,j)=>recoverFixture(i+17*j)),{i,large});
    for(const row of rows){result.hits+=row.hits;result.searches+=row.searches;result[row.type]++;}
  });
  t.diagnostic(JSON.stringify(result));
  assert.ok(result.same&&result.absent&&result.found>11&&result.searches>result.found);
  await t.test("a 20,000-line imported document uses bounded stack space",async()=>{
    const stats=await app.evaluate(()=>{
      const k=20000,row={left:0,right:16};
      const bars=[{stops:Array.from({length:k},(_,i)=>({end:i+1,next:i+1,last:i+1===k}))}];
      let calls=0;
      const result=TypeRDesktop.layout.recover(bars,Array(k).fill(row),5,7,(_,f,i)=>{calls++;return (i-f+1)*16;});
      return [result.length,result[k-1][1],calls];
    });
    assert.deepEqual(stats,[20000,19999,39999]);
  });
  assert.deepEqual(app.problems,[]);
});
