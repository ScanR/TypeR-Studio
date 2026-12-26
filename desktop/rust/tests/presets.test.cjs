"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const ATN=require("../../../web/atn.js"),ASL=require("../../../web/asl.js");
const source=fs.readFileSync(path.resolve(__dirname,"../../scripts/test-atn.js"),"utf8");
const desc=Function("ATN",source.slice(source.indexOf("const everything ="),source.indexOf('test("every value type'))+"\nreturn everything()")(ATN);
const v12=Function("Buffer",source.slice(source.indexOf("const v12 ="),source.indexOf("const parsed = ATN.parse(v12)"))+"\nreturn v12")(Buffer);
const name="Éclats ①";
const action=ATN.file("Netteté", [ATN.action(name,[ATN.step("set",desc),ATN.make.gaussianBlur({radius:2.76249})])]);
const two=ATN.file("Types", [ATN.action("Tous",[ATN.make.desaturate()])]);
const set={...action,moreSets:[two],trailing:"deadbeef01"};
const palette={version:16,sets:[action,two],trailing:"fe"};
const styles=[
  {name:"Effets",id:"388",style:ASL.toStyle({effects:{dropShadow:{distance:12.732,size:5.25,color:{r:11,g:22,b:170}}}})},
  {name:"$$$/Presets/Styles/Pop=Pop🎨",id:"072",style:ASL.toStyle({effects:{outerGlow:{size:4.7,opacity:55}},blending:{fill:87}})}
];
const tree=[{group:"Halo"},{style:0},{group:"Caractères"},{style:1},{end:true},{end:true}];
const standard=[
  ["Type.atn",new Uint8Array(ATN.write(action))],
  ["More.atn",new Uint8Array(ATN.write(set))],
  ["Legacy.atn",v12],
  ["Palette.psp",new Uint8Array(ATN.writePalette(palette))],
  ["Type.descriptor",ATN.writeDescriptor(desc)],
  ["Style.asl",ASL.write(styles,tree)],
];
const base="/Applications/Adobe Photoshop 2026";
const own=["Presets/Actions","Presets/Styles","Adobe Photoshop 2026.app/Contents/Required"]
  .map(dir=>path.join(base,dir)).filter(dir=>fs.existsSync(dir))
  .flatMap(dir=>fs.readdirSync(dir).filter(x=>/\.(atn|asl)$/.test(x)).map(x=>path.join(dir,x)));

test("Photoshop Actions, palettes, descriptors, grouped layer style files",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  for(const [name,bytes]of standard)fs.writeFileSync(path.join(work.dir,name),bytes);
  const checkFile=async({kind})=>{
    const [handle]=await showOpenFilePicker();
    const meta=await TypeRDesktop.openSource(handle);
    if((kind==="atn"||kind==="asl")&&!meta.metadataOnly)throw Error("Read whole file eagerly");
    const rec=await TypeRDesktop.readPreset(kind,meta);
    const file=await handle.getFile(),raw=new Uint8Array(await file.arrayBuffer());
    const fromBytes=await TypeRDesktop.readPreset(kind,new File([raw],file.name));
    const encode=v=>JSON.stringify(v,(_key,val)=>typeof val==="number"&&Object.is(val,-0)?"-0!":val);
    const canonical=v=>{
      if(!v||typeof v!=="object")return v;
      if(Array.isArray(v))return v.map(canonical);
      return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
    };
    if(encode(rec)!==encode(fromBytes))throw Error("File and bytes differ");
    const ATN=TypeRATN,ASL=TypeRASL;
    let a,b,expected;
    if(kind==="asl"){
      a=ASL.parse(raw);b=ASL.fromDescriptors(rec);
      expected=ASL.write(b.styles,b.hierarchy);
    }else{
      a=({atn:ATN.parse,psp:ATN.parsePalette,descriptor:ATN.parseDescriptor})[kind](raw);
      b=rec;
      expected=raw;
    }
    const aa=encode(canonical(a)),bb=encode(canonical(b));
    if(aa!==bb){
      let i=0;while(aa[i]===bb[i])i++;
      throw Error("Different field near "+aa.slice(i-16,i+30)+" / "+bb.slice(i-16,i+30));
    }
    const wire=kind==="asl"?ASL.descriptors(b.styles,b.hierarchy):rec;
    const out=await TypeRDesktop.writePreset(kind,wire);
    const at=expected.findIndex((v,i)=>out[i]!==v);
    if(at>=0||out.byteLength!==expected.byteLength){
      throw Error("Re-encoded length "+out.byteLength+" vs "+expected.byteLength+" byte "+at+" = "+out[at]+" vs "+expected[at]);
    }
    if(kind==="descriptor"){
      if(!Number.isNaN(ATN.get(rec,"nan ").value)||!Object.is(ATN.get(rec,"neg0").value,-0)||!Object.is(ATN.get(rec,"unfl").values[2],-0))
        throw Error("Floating-point bits changed");
    }
    return [out.byteLength,a.styles?.length||0,a.actions?.length||0];
  };
  let total=0,styleCount=0,sets=0;
  const one=async file=>{
    const name=path.basename(file),kind=name.split(".").pop();
    await t.test(name,async()=>{
      await app.pick(file);
      const [bytes,styles,actions]=await app.evaluate(checkFile,{kind},120000);
      assert.ok(bytes>0);styleCount+=styles;total++;sets+=actions;
    });
  };
  for(const [name] of standard)await one(path.join(work.dir,name));
  // Read only the presets shipped with Photoshop, never the live user's palette.
  for(const file of own){
    const copy=path.join(work.dir,path.basename(file));
    fs.copyFileSync(file,copy);
    await one(copy);
  }
  t.diagnostic(JSON.stringify({total,styleCount,sets,bundled:own.length}));
  await t.test("Open in the editor through native handles",async()=>{
    for(const name of ["Style.asl","Type.atn"]){
      await app.pick(path.join(work.dir,name));
      const info=await app.evaluate(async()=>{
        const [handle]=await showOpenFilePicker(),file=await TypeRDesktop.openSource(handle);
        const api=TypeRDesktop.readPreset;
        let format;
        TypeRDesktop.readPreset=async(...args)=>{
          const result=await api(...args);
          format=args[0];
          return result;
        };
        try{await TypeRApp.openFiles([{file,handle}]);}finally{TypeRDesktop.readPreset=api;}
        return [format,TypeRActions.sets.some(s=>s.name==="Netteté"),
          TypeRStyles.styles.some(s=>s.name==="Pop🎨"),TypeRStyles.groups.some(g=>g.name==="Caractères")];
      });
      assert.deepEqual(info,[name.split(".").pop(),name.endsWith("atn"),true,true]);
    }
  });
  await t.test("The desktop ignores embedded pattern pixels even beyond 2 GiB",{skip:process.platform==="win32"},async()=>{
    const file=path.join(work.dir,"sparse.asl"),size=0x80000007;
    const fd=fs.openSync(file,"w");
    try{
      const data=Buffer.from(standard.at(-1)[1]);
      data.writeUInt32BE(size,8);
      fs.writeSync(fd,data,0,12,0);
      fs.writeSync(fd,data,12,data.length-12,12+size);
    }finally{fs.closeSync(fd);}
    await app.pick(file);
    const value=await app.evaluate(async()=>{
      const [handle]=await showOpenFilePicker();
      handle.getFile=()=>{throw Error("Eagerly read file");};
      const meta=await TypeRDesktop.openSource(handle);
      return TypeRASL.fromDescriptors(await TypeRDesktop.readPreset("asl",meta)).hierarchy;
    });
    assert.deepEqual(value,tree);
  });
  await t.test("Invalid fields and truncations fail without returning a partial set",async()=>{
    const value=await app.evaluate(async()=>{
      const files=[
        ["atn",new Uint8Array([0,0,0,12,0,0,0,1,1,0,0,0,12,0,0])],
        ["asl",new Uint8Array(256)],["psp",new Uint8Array([0,0,0,16,255,255,255,255])],
        ["descriptor",new Uint8Array([255,0,0,1])]
      ];
      let caught=0;
      for(const [kind,data] of files){
        try{await TypeRDesktop.readPreset(kind,new File([data],"test"));}catch{caught++;}
      }
      try{await TypeRDesktop.writePreset("descriptor",{classId:"null",items:[["Test",{type:"Oops"}]]});}catch{caught++;}
      return caught;
    });
    assert.equal(value,5);
  });
  assert.deepEqual(app.problems,[]);
});
