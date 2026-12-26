"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {prepare,fixtures,openChapter}=require("./chapter.cjs");
const {makeSource,enlarge}=require("./scan.cjs");
const {layered}=require("./psd-fixture.cjs");
function globalLayers(source,big,tag){
  const slot=big?8:4,at=34+slot;
  const parts=big?Number(source.readBigUInt64BE(at)):source.readUInt32BE(at);
  const section=source.subarray(at,at+slot+parts);
  const tagHeader=Buffer.from("8BIM"+tag),outer=Buffer.alloc(slot);
  const body=Buffer.concat([Buffer.alloc(slot+4),tagHeader,section,Buffer.alloc(section.length%4)]);
  if(big)outer.writeBigUInt64BE(BigInt(body.length));else outer.writeUInt32BE(body.length);
  return Buffer.concat([source.subarray(0,34),outer,body,Buffer.alloc(2)]);
}
test("Read fonts, TextShapeR and chapter metadata without page pixels",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const {folder}=fixtures(work.profile,2,117,131);
  await prepare(app,"rust",folder);
  const number=6;
  for(const name of ["002.psd","003.psb"]){
    const len=await app.evaluate(makeSource,{name,w:1103,h:1427,n:number});
    assert.ok(len>300000);
  }
  const sparse=process.platform!=="win32";
  if(sparse)enlarge(folder,"003.psb","004.psb");
  await app.evaluate(openChapter,sparse?5:4);
  const expected=await app.evaluate(async()=>{
    const file=await (await benchDirectory.getFileHandle("003.psb")).getFile();
    const text=await TypeRPSD.readText(await file.arrayBuffer(),file);
    return JSON.stringify(text);
  });
  for(const name of ["002.psd","003.psb",...sparse?["004.psb"]:[]])await t.test(name,async()=>{
    const result=await app.evaluate(async name=>{
      const key="web-file://"+name,page=TypeRApp.chapterPage(key),handle=page.handle;
      const reject=async()=>{throw Error("Read whole page "+name);};
      const proto=Object.getPrototypeOf(handle),get=proto.getFile;
      const {ops,host}=TypeRPhotoshop;
      try{
        proto.getFile=reject;
        const file=await TypeRDesktop.psdMetadata(handle);
        const info=await TypeRPSD.readText(await file.arrayBuffer(),file);
        const doc=await ops.readDetached(file,file.name,true);
        const names=doc.state.layers.filter(l=>l.kind==="text").map(l=>l.name);
        ops.dropDetached(doc);
        const fonts=JSON.parse(await host.scanPsdFonts(key));
        const shape=JSON.parse(await host.scanTextShapeRTraining(key));
        if(fonts.error||shape.error)throw Error("Panel scan "+JSON.stringify([fonts.error,shape.error]));
        return {names,fontNames:fonts.layers.map(l=>l.layerName),shape:shape.entries.map(e=>[e.name,e.visible,e.text,e.error||null]),
          meta:JSON.stringify(info),size:file.size,docSize:page.file.size,open:TypeRPhotoshop.app.docs.map(d=>d.name)};
      }finally{proto.getFile=get;}
    },name);
    assert.deepEqual(result.open,["000.png"]);
    assert.equal(result.names.length,number);
    assert.deepEqual(result.names,result.fontNames);
    assert.equal(result.shape.length,number);
    assert.equal(result.shape.filter(v=>!v[1]).length,1);
    assert.ok(result.shape.every(v=>v[2].startsWith("Une page")&&!v[3]));
    assert.ok(result.size<result.docSize/3,{size:result.size,full:result.docSize});
    if(name==="004.psb")assert.ok(result.docSize>2**32);
    assert.deepEqual(JSON.parse(result.meta),JSON.parse(expected));
    t.diagnostic(result.size+" metadata bytes for "+result.docSize+" on disk");
  });
  for(const depth of [8,16,32])for(const big of [false,true])for(const global of [false,true]){
    const name="layout"+(big?".psb":".psd");
    await t.test([name,depth,global?"global":"main"].join(" "),async()=>{
      const data=layered({w:181,h:159,depth,mask:true,alpha:true,compression:1,big});
      const blob=global?globalLayers(data,big,depth===8?"Layr":"Lr"+depth):data;
      fs.writeFileSync(path.join(folder,name),blob);
      const result=await app.evaluate(async name=>{
        const h=await benchDirectory.getFileHandle(name);
        const file=await h.getFile();
        const raw=await __typerTestCall("decode/psd-text",{key:h.key});
        const read=async f=>{
          const doc=await TypeRPhotoshop.ops.readDetached(f,name,true);
          try{return doc.state.layers.map(l=>[l.kind,l.name,l.visible,l.opacity]);}
          finally{TypeRPhotoshop.ops.dropDetached(doc);}
        };
        return [raw.length,await read(file),await read(new File([raw],name))];
      },name);
      assert.ok(result[0]<400);
      assert.deepEqual(result[1],result[2]);
      assert.equal(result[1][0][1],"Ink");
    });
  }
  await t.test("truncated layer and forbidden key",async()=>{
    fs.writeFileSync(path.join(folder,"bad.psb"),layered({w:117,h:131,big:true}).subarray(0,74));
    const failure=await app.evaluate(async()=>{
      const file=await benchDirectory.getFileHandle("bad.psb");
      const input=async key=>__typerTestCall("decode/psd-text",{key}).then(()=>false,()=>true);
      return [await input(file.key),await input({token:"unknown",parts:[]})];
    });
    assert.deepEqual(failure,[true,true]);
  });
});
