"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const mac={skip:process.platform!=="darwin"};
test("System-only outlines keep the named face, full metrics and clean reload",mac,async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const report=await app.evaluate(async()=>{
    const D=TypeRDesktop,F=TypeRFonts;
    const input=await window.queryLocalFonts();
    const available=input.map(f=>f.postscriptName);
    const names=available.filter(n=>/^PingFang(?:SC|TC|MO|HK)-/.test(n));
    const ps="PingFangSC-Regular",strong="PingFangSC-Semibold";
    if(!names.includes(ps))return;
    if(!await D.systemFont(input.find(f=>f.postscriptName===ps)))return;
    await F.useInstalled();
    let raw=0;const load=D.installedFontBytes;
    D.installedFontBytes=entry=>{
      if(names.includes(entry.postscriptName))raw++;
      return load(entry);
    };
    await F.ready([ps,strong,"HiraginoSans-W3"]);
    const normal=F.get(ps),semi=F.get(strong);
    const keys=[];
    let max=0;
    for(const f of [normal,semi]){
      const raw=await D.systemTables(f);
      max=Math.max(max,raw.byteLength);
      const view=new DataView(raw),count=view.getUint16(4),tags=[];
      for(let j=0;j<count;j++)tags.push(String.fromCharCode(...new Uint8Array(raw,12+16*j,4)));
      keys.push(tags.sort());
      // Do not share writable copies with the shaper.
      new Uint8Array(raw).fill(0);
    }
    const measure=(face,text,n)=>{
      const m=D.measureGlyphs(face,{},text,n,0,false,false,"ja");
      if(!m)throw Error("No measurements for "+text+" "+n);
      return [m.width,m.actualBoundingBoxLeft,m.actualBoundingBoxRight,m.actualBoundingBoxAscent,m.actualBoundingBoxDescent];
    };
    const texts=["海と空","é…A","京、","歯車。","星","ＡＢＣ１２","、品","ほ。","日本語「文字」","漢字とひらがな"];
    const read=()=>[normal,semi].map(face=>texts.flatMap(text=>[12,19,24,31,45,105].map(n=>measure(face,text,n))));
    const cold=read(),again=read();
    const widths=[12,19,24,31,45,105].map(n=>measure(normal,"海",n)[0]/n);
    const bold=["i","W","!","字"].map(s=>[measure(normal,s,31),measure(semi,s,31)]);
    const before=await D.systemTables(normal);
    window.__typerEvent("fonts-changed");
    const fresh=read();
    const errors=[];
    for(const args of [{slot:0,glyphs:[1]},{slot:1,glyphs:[65535]},
      {slot:1,glyphs:[]},{slot:42,glyphs:[1]},{slot:1,glyphs:Array(513).fill(1)}]){
      try{await __typerTestCall("fonts/preview",args);errors.push(args.slot);}catch{}
    }
    return {names,keys,max,raw,first:new Uint8Array(before).slice(0,4).join(","),widths,bold,
      counts:cold.map(x=>x.length),same:JSON.stringify(cold)===JSON.stringify(again),
      renewed:JSON.stringify(cold)===JSON.stringify(fresh),errors};
  });
  if(!report){t.skip("macOS supplies a conventional OpenType program");return;}
  assert.deepEqual(report.counts,[60,60]);
  assert.ok(report.same&&report.renewed);
  assert.deepEqual(report.errors,[]);
  assert.equal(report.raw,0);
  assert.ok(report.max<2097152);
  assert.equal(report.first,"0,1,0,0");
  assert.ok(report.names.includes("PingFangSC-Semibold"));
  for(const tags of report.keys){
    for(const required of ["hmtx","name","cmap","maxp","head"])assert.ok(tags.includes(required),required);
    for(const omitted of ["hvgl","glyf","CFF ","CFF2"])assert.ok(!tags.includes(omitted),omitted);
  }
  assert.ok(report.bold.every(([a,b])=>a.some((n,k)=>Math.abs(n-b[k])>.005)));
  if(report.keys[0].includes("trak"))assert.ok(Math.max(...report.widths)-Math.min(...report.widths)>.0001);
  assert.deepEqual(app.problems,[]);
  t.diagnostic(JSON.stringify({names:report.names.length,maxProgramBytes:report.max,measurements:360}));
});

test("a Mac refresh sees a new collection, a replacement and a removal before queued updates",mac,async t=>{
  const fs=require("node:fs"),path=require("node:path");
  const {collection,createFaces}=require("./font-files.cjs");
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const made=await app.evaluate(createFaces);
  const bytes=name=>Buffer.from(made["TStudioTest"+name],"base64");
  const pair=collection([bytes("Regular"),bytes("Bold")]);
  const dir=path.join(work.profile,"TestFonts");
  const target=path.join(dir,"custom.ttc");
  const scan=()=>app.evaluate(async()=>{
    const files=await TypeRDesktop.newFonts();
    const names=(await queryLocalFonts()).map(f=>f.postscriptName).filter(name=>name.startsWith("TStudioTest")).sort();
    return {files,names};
  });
  const initial=await scan();
  assert.deepEqual(initial,{files:[],names:[]});
  fs.writeFileSync(target,pair);
  const fresh=await scan();
  assert.equal(fresh.files.length,1);
  assert.deepEqual(fresh.names,["TStudioTestBold","TStudioTestRegular"]);
  assert.deepEqual(await scan(),fresh);
  const loaded=await app.evaluate(async()=>{
    const postscriptNames=["TStudioTestBold"];
    const [item]=await queryLocalFonts({postscriptNames});
    window.testOldBlob=item.blob;
    await TypeRDesktop.newFonts(true);
    const [again]=await queryLocalFonts({postscriptNames});
    return (await again.blob()).size>0;
  });
  assert.equal(loaded,true);
  fs.writeFileSync(target,collection([bytes("New")]));
  const changed=await scan();
  assert.equal(changed.files.length,1);
  assert.notEqual(changed.files[0].key,fresh.files[0].key);
  assert.deepEqual(changed.names,["TStudioTestNew"]);
  assert.equal(await app.evaluate(async()=>{
    try{await window.testOldBlob();return "stale";}
    catch(error){return error.name;}
  }),"NotReadableError");
  fs.unlinkSync(target);
  const removed=await scan();
  assert.deepEqual(removed,initial);
  assert.equal(await app.evaluate(id=>TypeRDesktop.readFont(id),fresh.files[0].file),null);
});
