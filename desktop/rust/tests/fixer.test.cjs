"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const files=fs.readdirSync(path.resolve(__dirname,"../../../assets/fonts")).filter(v=>v.endsWith(".woff2")).map(name=>path.resolve(__dirname,"../../../assets/fonts",name));
const system=process.platform==="darwin"?["Arial.ttf","Comic Sans MS.ttf","Courier New Bold.ttf","Georgia.ttf","Verdana.ttf","STIXGeneral.otf"].map(name=>"/System/Library/Fonts/Supplemental/"+name)
  :process.platform==="linux"?["Sans","Serif","Mono"].map(name=>"/usr/share/fonts/truetype/liberation/Liberation"+name+"-Regular.ttf")
  :["arial.ttf","cour.ttf","verdana.ttf","segoeui.ttf"].map(name=>path.join(process.env.SystemRoot||"C:\\Windows","Fonts",name));
test("Font FixeR, real outline import, edits, TTF export and independent decoding",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const inspect=async()=>{
    const ask=(worker,data)=>new Promise((ok,no)=>{
      worker.onerror=e=>no(Error(e.message));
      worker.onmessage=({data})=>data?.error?no(Error("Worker rejected the font")):ok(data);
      worker.postMessage(data);
    });
    function difference(a,b){
      let changed=0,missing=0,distance=0,outline=0;
      const examples=[];
      const codes=new Set([...a.keys(),...b.keys()]);
      for(const c of codes){
        const x=a.get(c),y=b.get(c);
        if(!x||!y){missing++;if(examples.length<5)examples.push([c,"missing"]);continue;}
        if(x.width!==y.width)changed++;
        let distinct=x.contours.length!==y.contours.length;
        for(let i=0;i<x.contours.length&&!distinct;i++){
          const r=x.contours[i],s=y.contours[i];
          if(r.length!==s.length){distinct=true;break;}
          for(let j=0;j<r.length;j++){
            const delta=Math.max(Math.abs(r[j].x-s[j].x),Math.abs(r[j].y-s[j].y));
            if(delta||!!r[j].onCurve!==!!s[j].onCurve){
              if(examples.length<5)examples.push([c,i,j,r[j],s[j]]);
              distance=Math.max(distance,delta);
              distinct=true;
              break;
            }
          }
        }
        if(distinct){outline++;if(examples.length<5)examples.push([c,x.contours.length,y.contours.length]);}
      }
      return {missing,outline,widths:changed,distance,examples};
    }
    const original=new Worker("font-fixer-worker.js"),native=TypeRDesktop.createFontFixerWorker();
    try{
      const data=await(await(await showOpenFilePicker())[0].getFile()).arrayBuffer();
      const [a,b]=await Promise.all([ask(original,{buffer:data.slice(0)}),ask(native,{buffer:data.slice(0)})]);
      const first=difference(a.glyphs,b.glyphs);
      const fields=["fontFamily","fontSubFamily","postScriptName","version","designer","manufacturer","description","copyright"];
      const mismatch=fields.filter(k=>(a.name[k]||"").trim()!==(b.name[k]||"").trim());
      const letter=b.glyphs.get(65)||[...b.glyphs.values()].find(g=>g.contours.length);
      const edits=new Map();
      const outline=structuredClone(letter);
      outline.width+=17;
      for(const ring of outline.contours)for(const p of ring)p.x+=5;
      edits.set(65,outline);
      edits.set(0x2601,structuredClone(letter));
      edits.set(0x1f392,{width:511,contours:[[
        {x:-40,y:250,onCurve:true},{x:52,y:-315,onCurve:false},
        {x:425,y:100,onCurve:true},{x:75,y:400,onCurve:true}]
      ]});
      const info={...Object.fromEntries(fields.map(k=>[k,b.name[k]||""])),
        fontFamily:"Studio Épreuve",fontSubFamily:"Regular",postScriptName:"StudioEpreuve-Regular",version:"Version 1.4",designer:"Grillé"};
      const modified=await ask(native,{name:info,edits});
      await new FontFace("StudioEpreuve",modified.buffer).load();
      const decoded=await ask(original,{buffer:modified.buffer.slice(0)});
      const expected=new Map(b.glyphs);
      for(const [code,edit]of edits)expected.set(code,edit);
      const second=difference(expected,decoded.glyphs);
      const checksum=buffer=>{
        const v=new DataView(buffer);
        let sum=0;
        for(let i=0;i<v.byteLength;i+=4)sum=(sum+v.getUint32(i))>>>0;
        return sum===0xb1b0afba;
      };
      const reset=await ask(native,{name:info,edits:new Map()});
      const again=await ask(original,{buffer:reset.buffer.slice(0)});
      const third=difference(b.glyphs,again.glyphs);
      return {backend:native.backend,count:b.glyphs.size,em:b.em===a.em,first,mismatch,second,third,
        loaded:decoded.name.fontFamily===info.fontFamily&&decoded.name.designer===info.designer,
        identity:b.sourceId===a.sourceId,reopened:modified.sourceId===decoded.sourceId,
        checksums:checksum(modified.buffer)&&checksum(reset.buffer)};
    }finally{native.terminate();original.terminate();}
  };
  let counts=0,native=0;
  for(const entry of [...files,...system.filter(file=>fs.existsSync(file))]){
    const name=path.basename(entry);
    await t.test(name,async()=>{
      const file=path.join(work.dir,name);
      fs.copyFileSync(entry,file);
      await app.pick(file);
      const report=await app.evaluate(inspect,null,90000);
      counts+=report.count;
      if(report.backend==="rust")native++;
      if(process.env.VERBOSE||report.first.outline||report.first.missing||report.second.outline||report.second.missing||report.mismatch.length||!report.identity)t.diagnostic(name+" "+JSON.stringify(report));
      assert.equal(report.backend,"rust");
      for(const key of ["em","checksums","reopened","identity","loaded"])assert.equal(report[key],true,key);
      for(const item of [report.first,report.second,report.third]){
        for(const key of ["widths","missing","outline"])assert.equal(item[key],0,JSON.stringify(item));
      }
      assert.deepEqual(report.mismatch,[]);
    });
  }
  t.diagnostic(JSON.stringify({native,counts}));
  assert.deepEqual(app.problems,[]);
});
