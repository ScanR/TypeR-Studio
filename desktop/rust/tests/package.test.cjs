"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {archive}=require("./zip-fixture.cjs");
const W="http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const xml=Buffer.from('<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="'+W+'" xmlns:x="urn:x"><w:body>'+
  '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">  Bonjour </w:t></w:r>'+
  '<w:r><w:rPr><w:b w:val="1"/></w:rPr><w:t>à toutes</w:t><w:tab/></w:r><x:r><w:t>ignore</w:t></x:r>'+
  '<w:r><w:rPr><w:i/><w:b w:val="0"/></w:rPr><w:t>et tous !</w:t></w:r></w:p><w:p/>'+
  '<w:p><w:r><w:rPr><w:i/><w:b/></w:rPr><w:t>漫画 </w:t><w:t>&amp; bulles</w:t><w:br/><w:noBreakHyphen/><w:t>こんにちは</w:t></w:r>'+
  '<w:r><w:rPr><w:b w:val="OFF"/><w:i w:val="false"/></w:rPr><w:cr/><w:t>une fin…</w:t></w:r></w:p></w:body></w:document>');
const word="  **Bonjour à toutes**\t*et tous !*\n\n***漫画 & bulles\n-こんにちは***\n**une fin…**";
const title="application/vnd.adobe.indesign-idml-package";
test("Studio packages and formatted Word scripts",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const desktop=path.resolve(__dirname,"../../../web/app.js");
  const source=fs.readFileSync(desktop,"utf8");
  const docx=source.slice(source.indexOf("  const WORD = "),source.indexOf("  const importScriptFile ="));
  const text=path.join(work.dir,"scénario 漫画.docx");
  fs.writeFileSync(text,archive([
    {name:"[Content_Types].xml",data:Buffer.from("<Types/>")},
    {name:"word/document.xml",descriptor:true,data:xml},
    {name:"word/media/unused.jpeg",data:Buffer.from("unsupported compression, should not read"),method:9}
  ]).bytes);
  for(const marks of [true,false]){
    await t.test("Extract Word paragraphs, merge emphasis and retain tabs, marks "+marks,async()=>{
      await app.pick(text);
      const result=await app.evaluate(async({marks,src})=>{
        const [handle]=await showOpenFilePicker();
        const get=handle.getFile.bind(handle);
        const file=await get();
        const wordText=new Function("Kit",src+";return wordText")(TypeRKit);
        const original=TypeRDesktop.readPackage;
        const js=async()=>{
          TypeRDesktop.readPackage=null;
          try{return await wordText(file,marks);}finally{TypeRDesktop.readPackage=original;}
        };
        const before=await js();
        const bytes=await file.arrayBuffer();
        const memory=await original(new File([bytes],file.name),"word",marks);
        handle.getFile=()=>{throw Error("Read the entire package");};
        const item=await TypeRDesktop.openSource(handle);
        const current=await original(item,"word",marks);
        return {metadata:item.metadataOnly,before,current,memory};
      },{marks,src:docx});
      const plain=marks?word:word.replace(/\*/g,"");
      assert.deepEqual(result,{metadata:true,before:plain,current:plain,memory:plain});
    });
  }
  await t.test("Opening a DOCX stores the formatted text in the panel",async()=>{
    await app.pick(text);
    const result=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const file=await TypeRDesktop.openSource(handle);
      const original=TypeRDesktop.readPackage;
      let used=false;
      try{
        TypeRDesktop.readPackage=async(...args)=>{
          const value=await original(...args);used=typeof value==="string";return value;
        };
        await TypeRApp.openFiles([{file,handle}]);
        const data=JSON.parse(TypeRKit.read(TypeRKit.activeStoragePath()));
        return {text:data.tabs.find(t=>t.id===data.currentTabId).text,used};
      }finally{TypeRDesktop.readPackage=original;}
    });
    assert.equal(result.text,word);assert.equal(result.used,true);
  });
  await t.test("Ignore thumbnails and Finder metadata while preserving font bytes",async()=>{
    const file=path.join(work.dir,"styles.zip");
    fs.writeFileSync(file,archive([
      {name:"Dossier/例.json",data:Buffer.from('{"name":"Été"}'),descriptor:true},
      {name:"fonts/Type.OTF",data:Buffer.from([1,2,3,255]),store:true},
      {name:"__MACOSX/NotIncluded.woff",data:Buffer.from("no")},
      {name:"fonts/._Second.ttf",data:Buffer.from("no")},
      {name:"preview.png",method:9,data:Buffer.of(0)}
    ]).bytes);
    await app.pick(file);
    const result=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker(),file=await TypeRDesktop.openSource(handle);
      const {fonts,json}=await TypeRKit.readArchive(file);
      return {list:fonts.map(x=>[x.name,[...new Uint8Array(x.buffer)]]),json};
    });
    assert.deepEqual(result,{list:[["Type.OTF",[1,2,3,255]]],json:[{name:"例.json",text:'{"name":"Été"}'}]});
  });
  for(const entries of [0,1,25,512]){
    await t.test("ZIP output, UTF-8 member names, uncompressed mimetype and exact comment, "+entries,async()=>{
      const result=await app.evaluate(async({entries,title})=>{
        const enc=new TextEncoder();
        const files=Array.from({length:entries},(_,i)=>i?{name:"Stories/chapitre-"+i+" 🎨.xml",data:enc.encode("Lien "+i+" "+("texte".repeat((i*3)%29)))}:
          {name:"mimetype",store:true,data:enc.encode(title)});
        if(entries>1)files[1].data=new Uint8Array(0);
        const comment=enc.encode("Été");
        const native=TypeRDesktop.writePackage;
        let used=false;
        try{
          TypeRDesktop.writePackage=async(...args)=>{
            const out=await native(...args);used=!!out;return out;
          };
          const blob=await TypeRKit.writeArchive(files,comment);
          const data=await blob.arrayBuffer();
          const book=TypeRKit.zipEntries(data,true);
          if(!book.comment.every((b,i)=>comment[i]===b))throw Error("Archive comment");
          if(book.entries.length!==entries)throw Error("Count");
          for(let i=0;i<entries;i++){
            const item=book.entries[i],wanted=files[i];
            if(item.name!==wanted.name||item.size!==wanted.data.length)throw Error(item.name);
            if(!i&&(item.method!==0||item.local!==0))throw Error("Stored mimetype first");
            const src=await book.read(item);
            if(!new Uint8Array(src).every((v,k)=>v===wanted.data[k]))throw Error("Bytes");
          }
          return used;
        }finally{TypeRDesktop.writePackage=native;}
      },{entries,title});
      assert.ok(result);
    });
  }
  await t.test("Read disk IDML lazily and preserve the original File if the path changes",async()=>{
    const file=path.join(work.dir,"chapter.idml");
    const docs=[
      {name:"mimetype",store:true,data:Buffer.from(title)},
      {name:"designmap.xml",descriptor:true,data:Buffer.from("<Document/>")},
      {name:"Spreads/été.xml",data:Buffer.from("日本語")},
      {name:"META-INF/test",data:Buffer.of(1,2,3)},
    ];
    fs.writeFileSync(file,archive(docs).bytes);
    await app.pick(file);
    const first=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      window.packageSnapshot=await handle.getFile();
      window.packageMeta=await TypeRDesktop.openSource(handle);
      const items=await TypeRDesktop.readPackage(packageMeta,"idml");
      return {keys:Object.keys(items),lazy:packageMeta.metadataOnly,text:new TextDecoder().decode(items["Spreads/été.xml"])};
    });
    assert.deepEqual(first,{keys:docs.map(d=>d.name).reverse(),lazy:true,text:"日本語"});
    fs.writeFileSync(file,Buffer.from("changed"));
    assert.deepEqual(await app.evaluate(async()=>{
      const original=await TypeRDesktop.readPackage(packageSnapshot,"idml");
      const stale=await TypeRDesktop.readPackage(packageMeta,"idml");
      const files=await TypeRDesktop.readPackage(new Uint8Array(await packageSnapshot.arrayBuffer()),"idml");
      return [!!original,!!stale,new TextDecoder().decode(files["designmap.xml"])];
    }),[false,false,"<Document/>"]);
  });
  assert.deepEqual(app.problems,[]);
});
