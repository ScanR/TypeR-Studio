"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFileSync,spawnSync}=require("node:child_process");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const {archive}=require("./zip-fixture.cjs");
const {seven}=require("./seven-fixture.cjs");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const png=new PNG({width:83,height:35});png.data.fill(255);
for(let i=0;i<png.data.length;i+=4){png.data[i]=i&255;png.data[i+1]=(i*31)&255;}
const image=PNG.sync.write(png);
const files=[
  {name:"Dessin/"},
  {name:"Dessin/Étoile.png",data:image},
  {name:"__MACOSX/Brush.sut",data:Buffer.from("do not import")},
  {name:"Dessin/.hidden/ignore.png",data:image},
  {name:"漫画/trait.sut",data:Buffer.alloc(141523,172)},
  {name:"NOTICE.txt",data:Buffer.from("Licence")},
  {name:"2/2.png",data:image},
  {name:"empty"},{name:"2/a.zip",data:archive([{name:"3/🔥.png",data:image}]).bytes}
];
const wanted=[files[1],files[4],files[6],files[8]];
const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
const expected=wanted.map(({name,data})=>[name,hash(data)]);
const py=spawnSync("python3",["-c","import lzma"]).status===0;
const bsd=spawnSync("bsdtar",["--version"]).status===0;
test("Library packs, compression, groups and nested imports",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const file=path.join(work.dir,"Trames.7z");
  const read=async()=>{
    await app.pick(file);
    return app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const lazy=await TypeRDesktop.openSource(handle);
      if(!lazy.metadataOnly)throw Error("Materialised the whole library");
      const pack=await TypeRDesktop.readPackage(lazy,"materials");
      if(!pack)return null;
      const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(x=>x.toString(16).padStart(2,"0")).join("");
      return Promise.all(pack.unpacked.map(async e=>[e.name,await hash(e.bytes)]));
    });
  };
  for(const method of ["copy","store2","lzma","lzma2"]){
    for(const solid of [true,false]){
      const skip=method.startsWith("lzma")&&!py;
      await t.test(method+(solid?" solid":" one block per file"),{skip:skip&&"Python lzma unavailable"},async()=>{
        fs.writeFileSync(file,seven(files,{method,solid,header:solid?method:null}));
        assert.deepEqual(await read(),expected);
      });
    }
  }
  await t.test("Solid streams keep their offsets and checksums across skipped files",async()=>{
    const noise=Buffer.alloc(211643);
    for(let i=0;i<noise.length;i++)noise[i]=(i*107+(i>>>8))&255;
    const set=[
      {name:"ignored.bin",data:noise},wanted[0],{name:"notes.txt",data:noise.subarray(0,1)},
      wanted[1],{name:".private/pic.png",data:noise},wanted[2],{name:"tail.txt",data:noise}
    ];
    for(const method of ["copy","store2",...(py?["lzma","lzma2"]:[])]){
      fs.writeFileSync(file,seven(set,{method,header:method}));
      assert.deepEqual(await read(),expected.slice(0,3),method);
    }
    for(const method of ["copy","store2"])for(const badCRC of ["packed","block","member"]){
      fs.writeFileSync(file,seven(set,{method,badCRC}));
      assert.equal(await read(),null,method+" "+badCRC);
    }
  });
  await t.test("7zip written independently by libarchive",{skip:!bsd&&"bsdtar unavailable"},async()=>{
    const root=path.join(work.dir,"real");
    fs.mkdirSync(root);
    for(const {name,data}of wanted){
      fs.mkdirSync(path.join(root,path.dirname(name)),{recursive:true});fs.writeFileSync(path.join(root,name),data);
    }
    // With LANG=C libarchive replaces every byte above ASCII when it
    // writes the UTF-16 file list. Select a UTF-8 locale for this fixture.
    const options=process.platform==="linux"?{env:{...process.env,LC_ALL:"C.UTF-8"}}:{};
    execFileSync("bsdtar",["--format","7zip","-cf",file,"-C",root,...wanted.map(row=>row.name)],options);
    assert.deepEqual((await read())?.sort(),expected.slice().sort());
  });
  await t.test("Archive tables, CRC and truncated headers",async()=>{
    const base=seven(wanted,{method:"store2",header:"copy"});
    const broken=seven(wanted,{broken:true});
    for(const data of [broken,base.subarray(0,27),base.subarray(0,base.length-1)]){
      fs.writeFileSync(file,data);assert.equal(await read(),null);
    }
  });
  const pack=seven([{name:"Encres/Gris.png",data:image},{name:"Noir.png",data:image}],{method:"store2"});
  const zip=archive([{name:"Effets/Pack.7z",data:pack},{name:"Exprès.png",data:image,descriptor:true}]).bytes;
  const chapter=path.join(work.dir,"Bibliothèque.zip");fs.writeFileSync(chapter,zip);
  await t.test("Separate worker receives no credentials and reports the same group names as the web importer",async()=>{
    await app.pick(chapter);
    const results=await app.evaluate(async()=>{
      const [h]=await showOpenFilePicker();
      const data=await (await h.getFile()).arrayBuffer();
      const run=async worker=>{
        const out=[],nested=[];
        await new Promise((ok,no)=>{
          worker.onerror=e=>no(Error(e.message));
          worker.onmessage=({data})=>{
            if(data.type==="archive-bytes")nested.push(Object.keys(data).sort());
            if(data.type==="picture")out.push([data.name,data.group,data.file.size]);
            if(data.type==="done")ok();
            if(["skipped","error"].includes(data.type))no(Error(JSON.stringify(data)));
          };
          worker.postMessage({id:42,op:"import",files:[{name:h.name,bytes:data}]});
        });
        worker.terminate();
        return {out,nested};
      };
      return Promise.all([run(new Worker("csp-worker.js")),run(TypeRDesktop.createMaterialWorker())]);
    });
    const [reference,rust]=results;
    assert.deepEqual(rust.nested,[["bytes","type"],["bytes","type"]]);
    assert.deepEqual(rust.out,reference.out);
    assert.deepEqual(rust.out,[["Exprès.png","Bibliothèque",image.length],["Gris.png","Encres",image.length],["Noir.png","Effets",image.length]]);
  });
  await t.test("Import a stamped ZIP of 7z material groups into the actual library",async()=>{
    await app.pick(chapter);
    const value=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      const file=await TypeRDesktop.openSource(handle);
      const original=TypeRDesktop.readPackage;let calls=0;
      try{
        TypeRDesktop.readPackage=async(...args)=>{
          const pack=await original(...args);if(pack?.unpacked)calls++;
          return pack;
        };
        TypeRPhotoshop.ops.newDocument({width:600,height:500,name:"Archives",resolution:72,background:"transparent"});
        await TypeRLibrary.importFiles([{file,handle}]);
        return calls;
      }finally{TypeRDesktop.readPackage=original;}
    });
    assert.equal(value,2);
    await app.waitForFunction(()=>document.querySelectorAll(".library__tile").length===3);
  });
  assert.deepEqual(app.problems,[]);
});
