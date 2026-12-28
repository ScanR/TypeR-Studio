"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const paragraphs=require("./paragraph-fixture.cjs");
test("Bounds and caret positions of horizontal lines and vertical columns",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const read=f=>fs.readFileSync(path.resolve(__dirname,"../../../web",f),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),read("photoshop.js").replace("window.TypeRPhotoshop = {",
    "window.compareRows={measureRuns,measureColumn};window.TypeRPhotoshop = {"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const fixture=paragraphs();
  await app.evaluate("window.paragraphs=("+paragraphs+")();true");
  await app.evaluate(async()=>{
    await TypeRFonts.ready(TypeRFonts.BUILTIN.map(f=>f.postScriptName));
    await Promise.all(TypeRFonts.BUILTIN.map(async f=>{
      for(let k=0;k<60&&!TypeRFonts.verticalOf(f);k++)await new Promise(requestAnimationFrame);
    }));
    if(!await TypeRDesktop.layoutReady)throw Error("Layout engine failed");
    const PS=TypeRPhotoshop;
    PS.ops.newDocument({name:"Lines",width:800,height:2400,resolution:72,background:"#fff"});
    const base=PS.ops.newText(200,100,"a").params.layerText.textStyleRange[0].textStyle;
    window.rowCase=(i,k)=>{
      const {measureRuns,measureColumn}=compareRows;
      const D=TypeRDesktop,layout=D.layout;
      const each=paragraphs.each(i,k),runs=[];
      const empty=k%38===0;
      const extra=["","\t\t\t","AV","A\u0301, \t—\tZe\u0301ro","…11月 \r","猫12歳、15…","ßtaß","T","AVa","𝌆 et 𝗔","\u00a0","🇫🇷\t★☆","「？」「！」","W🦊e\u0301"];
      const list=empty?[]:k%37===1?[{text:"\t\t"}]:[...each.rows,{text:extra[k%extra.length]}];
      for(const [j,row]of list.entries()){
        const font=TypeRFonts.BUILTIN[(k+j)%TypeRFonts.BUILTIN.length];
        const size=8.5+((i*3+j+k)%62)*.79;
        const style={...base,...row.style,size,impliedFontSize:size,tracking:k%13*80-120,
          fontPostScriptName:font.postScriptName,fontName:font.family,fontStyleName:font.style,
          horizontalScale:67+k%22*4,verticalScale:51+(k*37+i)%120,baselineShift:(i-j+k)%25-12,
          antiAlias:"antiAliasSmooth",impliedBaselineShift:(k+j)%5?undefined:-3,
          baselineDirection:["normal","rotated","cross"][(k+i+j)%3],
          fontCaps:["normal","allCaps","smallCaps"][j%3],kerning:k%4===0?-90:k%3===0?180:0};
        runs.push({text:row.text,style});
      }
      if(k%7===4&&runs.length){
        const prev=runs.at(-1);
        runs.push({style:{...prev.style,kerning:120},text:"A"},{style:{...prev.style,kerning:0,autoKern:"opticalKern"},text:"V"});
      }
      let active=0,stops=0;
      const check=(vertical,carets)=>{
        const evaluate=()=>{
          const where=carets?[]:null;
          const values=vertical?measureColumn(runs,each.resolution,where):measureRuns(runs,each.resolution);
          if(carets)stops+=where.length;
          return JSON.stringify({values,where},(name,v)=>{
            if(name==="run")return runs.indexOf(v);
            if(typeof v==="number"&&!Number.isFinite(v))return String(v);
            return v;
          });
        };
        D.layout={...layout,row:null};
        const expected=evaluate();
        D.layout={...layout,row(...args){const result=layout.row(...args);if(result)active++;return result;}};
        const found=evaluate();
        if(expected!==found){
          let at=0;while(expected[at]===found[at])at++;
          throw Error("Line "+[i,k,vertical,carets,at]+" "+JSON.stringify([
            expected.slice(Math.max(0,at-35),at+95),found.slice(Math.max(0,at-35),at+95)]));
        }
      };
      try{check(false,false);check(true,true);check(true,false);}finally{D.layout=layout;}
      if(active!==3)throw Error("Skipped native row "+[i,k,active]);
      return stops/2;
    };
  });
  const samples=process.env.TYPER_LARGE_TESTS?83:21;
  let stops=0;
  for(let i=0;i<fixture.examples.length;i++){
    await t.test("Letter widths, tabs and baseline "+i,async()=>{
      stops+=await app.evaluate(({i,samples})=>{
        let total=0;for(let k=0;k<samples;k++)total+=rowCase(i,k);return total;
      },{i,samples},60000);
    });
  }
  t.diagnostic(JSON.stringify({lines:samples*3*fixture.examples.length,stops}));
  await t.test("Reuse layout instances when paragraph wrapping measures its own runs",async()=>{
    const result=await app.evaluate("(async()=>{"+
      "const Base=WebAssembly.Instance;let count=0;"+
      "WebAssembly.Instance=class extends Base{constructor(...a){count++;super(...a);}};"+
      "try{const out=await "+require("../benchmarks/paragraph.cjs")+";return {count,lines:out.lines};}"+
      "finally{WebAssembly.Instance=Base;}})()",null,30000);
    assert.ok(result.lines>5000);
    // Initial allocations and worker modules count too. The unpooled
    // implementation created more than 700 instances in this test.
    assert.ok(result.count<12,JSON.stringify(result));
    t.diagnostic(JSON.stringify(result));
  });

  await t.test("Native horizontal metrics only set the measurement font on a browser fallback",async()=>{
    const result=await app.evaluate(()=>{
      const D=TypeRDesktop,PS=TypeRPhotoshop;
      const proto=CanvasRenderingContext2D.prototype,font=Object.getOwnPropertyDescriptor(proto,"font");
      const layout=D.layout,original=D.measureGlyphs;
      const style=PS.ops.newText(200,100,"b").params.layerText.textStyleRange[0].textStyle;
      const measure=size=>PS.lineWidth([{ch:"A",style:{...style,size,impliedFontSize:size}}],{resolution:72});
      let writes=0,handled=0;
      try{
        D.layout=null;D.measureGlyphs=()=>undefined;
        const expected=[31,67].map(measure);
        D.layout=layout;
        Object.defineProperty(proto,"font",{...font,set(value){writes++;font.set.call(this,value);}});
        D.measureGlyphs=(_font,_style,_text,size)=>{
          if(size===31||size===67)return;
          handled++;
          return {width:13,actualBoundingBoxAscent:10,actualBoundingBoxDescent:2,
            actualBoundingBoxLeft:0,actualBoundingBoxRight:13};
        };
        const before=[17,22,44].map(measure),eager=writes;
        const fallback=[measure(31),measure(67)];
        return {handled,before,eager,expected,fallback,writes};
      }finally{
        Object.defineProperty(proto,"font",font);
        D.layout=layout;D.measureGlyphs=original;
      }
    });
    assert.equal(result.handled,3);
    assert.deepEqual(result.before,[13,13,13]);
    assert.deepEqual(result.fallback,result.expected);
    assert.equal(result.eager,0);
    assert.equal(result.writes,2);
  });
  assert.deepEqual(app.problems,[]);
});
