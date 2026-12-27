"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const fixture=require("./paragraph-fixture.cjs");
test("Place measured lines, justify, centre and clip text",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const read=f=>fs.readFileSync(path.resolve(__dirname,"../../../web",f),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),read("photoshop.js").replace("window.TypeRPhotoshop = {",
    "window.compareFrame={wrappedLines,splitLines,placedLines,computeLineXs};window.TypeRPhotoshop = {"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const samples=process.env.TYPER_LARGE_TESTS?83:21;
  const {examples}=fixture();
  await app.evaluate("window.paragraphs=("+fixture+")();true");
  await app.evaluate(async()=>{
    await Promise.all(["en","fr","de","tr","es"].map(k=>TypeRHyphenation.load(k)));
    await TypeRFonts.ready(["WildjessNormal"]);
    await document.fonts.ready;
    const PS=TypeRPhotoshop,{ops}=PS;
    ops.newDocument({name:"Typography",width:2400,height:3500,resolution:72,background:"#fff"});
    const sample=ops.newText(200,100,"T").params.layerText;
    const base=sample.textStyleRange[0].textStyle;
    window.frameCase=(i,k)=>{
      const {splitLines,wrappedLines,placedLines,computeLineXs}=compareFrame;
      const D=TypeRDesktop,engine=D.layout;
      const f=paragraphs.each(i,k),resolution=f.resolution;
      const lt={...sample};
      const textAll=f.rows.map(r=>r.text).join(""),text=k%11===0?"  \t   ":textAll;
      const vertical=(i*17+k)%7===0,boxed=(k%6)!==0;
      const direction=k%2?"dirLeftToRight":"dirRightToLeft";
      const auto=k%9===0,centre=k%3===0;
      const shape={textType:boxed?"box":"point",orientation:vertical?"vertical":"horizontal"};
      if(boxed)shape.box={width:91+k*7%271,height:k%5?279+(k*37)%583:11,verticalAlign:centre?"center":"top",autoHeight:auto};
      const key=k%10===0?"":(k%4===0?"\n":"")+(k%7===0?"  ":"")+text+
        (k%3===0?"  \r\n\r\nA  test \t Salut, qui est  là ? \tété.  ":"")+(k%11===0?"\n":"");
      const ranges=[];
      for(let j=0;j<key.length;j+=17){
        const id=(i+j)%3;
        const size=11+(k*19)%28;
        const style={...base,...f.rows[id%f.rows.length]?.style,impliedFontSize:size,size,autoLeading:(i+k+j)%5!==0,leading:20+(i+j)%23,
          syntheticBold:(j+k)%7===0,syntheticItalic:(i+j+k)%9===0,baselineShift:j%3-1,
          horizontalScale:72+(j+i)%48,verticalScale:90+id*13,tracking:(k+j)*7%200-80,
          kerning:k%23?-1*(k%19===0?37:0):180,
          baselineDirection:["normal","rotated","cross"][id]};
        ranges.push({from:j,to:Math.min(key.length,j+17),textStyle:style});
      }
      const p={alignment:["left","center","right"][(k+i)%3],hangingRoman:k%5===1,autoLeadingPercentage:[1,1.15,1.42][(k+i)%3],
        spaceBefore:k*7%17,spaceAfter:k*5%13,firstLineIndent:k*7%11-3,startIndent:k%8,endIndent:k%5,
        justify:[false,"all","lastLeft"][k%3],directionType:direction};
      Object.assign(lt,{textKey:key,textStyleRange:ranges,antiAlias:k%2?"antiAliasSmooth":"antiAliasSharp",textShape:[shape],
        paragraphStyleRange:[{from:0,to:key.length,paragraphStyle:p}]});
      const runs=k%4===3?splitLines(lt):wrappedLines(lt,resolution);
      if(k%3)for(let j=0;j<runs.length;j++)runs[j].insets={left:j*11%21,right:j*7%16};
      let active=false,normal,value;
      try{
        D.layout={...engine,place:null};
        normal=placedLines(lt,resolution,runs);
        D.layout={...engine,place(...args){const result=engine.place(...args);active=!!result;return result;}};
        value=placedLines(lt,resolution,runs);
      }finally{D.layout=engine;}
      if(!active)throw Error("Placement skipped");
      const hidden=runs.slice(value.lines.length);
      const lost=hidden.some(line=>line.some(r=>r.text.trim()));
      if(lost!==value.cutsText)throw Error("Blank line confused with clipped text");
      const ignore=(name,v)=>name==="cutsText"&&!("cutsText" in normal)?undefined:
        name==="style"||name==="wrapped"?null:
        (typeof v==="number"&&!Number.isFinite(v)?String(v):v);
      const ref=JSON.stringify(normal,ignore),actual=JSON.stringify(value,ignore);
      if(ref!==actual){
        let at=0;while(at<ref.length&&ref[at]===actual[at])at++;
        throw Error("Placement "+[i,k,at]+" "+JSON.stringify([ref.slice(Math.max(0,at-45),at+100),actual.slice(Math.max(0,at-45),at+100)]));
      }
      return [value.lines.length,+value.overflow,+value.cutsText,+!!value.shift,
        value.lines.filter(l=>l.tabShift).length,value.lines.filter(l=>l.extra).length,+vertical,+boxed];
    };
  });
  const sums=Array(8).fill(0);
  for(let i=0;i<examples.length;i++)await t.test("Fit and clip script "+i,async()=>{
    const result=await app.evaluate(({i,samples})=>Array.from({length:samples},(_,k)=>frameCase(i,k)),{i,samples},60000);
    result.forEach(sample=>sample.forEach((v,j)=>sums[j]+=v));
  });
  t.diagnostic("Lines, overflow, clipped, centred, tabs, justification, vertical, framed "+sums);
  assert.ok(sums.every(n=>n>0));
  assert.deepEqual(app.problems,[]);
});
