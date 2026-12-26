"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
const base="/Applications/Adobe Photoshop 2026";
const own=["Presets/Color Swatches","Adobe Photoshop 2026.app/Contents/Required"]
  .map(dir=>path.join(base,dir)).filter(dir=>fs.existsSync(dir))
  .flatMap(dir=>fs.readdirSync(dir).filter(x=>/\.(aco|ase)$/.test(x)).map(x=>path.join(dir,x)));
function u16(n){const b=Buffer.alloc(2);b.writeUInt16BE(n);return b;}
function u32(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;}
function float(n){const b=Buffer.alloc(4);b.writeFloatBE(n);return b;}
function text(s){return Buffer.from(s+"\0","utf16le").swap16();}
function aco(version=2){
  const count=750;
  const entries=[u16(version),u16(count)];
  for(let i=0;i<count;i++){
    const kind=[0,1,2,7,8,1213][i%6];
    const name="  Test 青🎨 "+i+"  ";
    entries.push(u16(kind),u16((i*8531)%(kind>=7?12200:65536)),u16((i*3117)&65535),u16((i*512)&65535),u16((i*113)&65535));
    if(version===2)entries.push(u32(name.length+1),text(name));
  }
  return Buffer.concat(entries);
}
function ase(){
  const encode=(type,buf)=>Buffer.concat([u16(type),u32(buf.length),buf]);
  const parts=[encode(0xc001,text("Group"))];
  for(let i=0;i<875;i++){
    const [model,...color]=[
      ["RGB ",i/870,.125,.99],["LAB ",i/876,3,-50],["LAB ",50.,i/13-25,10],["CMYK",.4,i/900,.83,.5],
      ["Gray",i%210/211],["none",.1,.2]
    ][i%6];
    const name="  Shade 青🎨 "+i+"\0";
    parts.push(encode(1,Buffer.concat([u16(name.length+1),text(name),Buffer.from(model),...color.map(float),u16(i%3)])));
  }
  parts.push(encode(0xc002,Buffer.alloc(0)));
  return Buffer.concat([Buffer.from("ASEF"),u16(1),u16(0),u32(parts.length),...parts]);
}
test("Swatch exchange, named and legacy palettes in five colour spaces",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const values=[
    ["plain.aco",aco(1)],["names.aco",aco()],["duplicate.aco",Buffer.concat([aco(1),aco()])],
    ["cut.aco",Buffer.concat([aco(1),aco().subarray(0,272)])],["lists.ase",ase()],["alternate.aco",ase()]
  ];
  let colors=0,skipped=0;
  const check=async file=>{
    const name=path.basename(file);
    await t.test(name,async()=>{
      await app.pick(file);
      const data=await app.evaluate(async kind=>{
        const [h]=await showOpenFilePicker(),meta=await TypeRDesktop.openSource(h);
        if(!meta.metadataOnly)throw Error("Read whole catalogue first");
        const sw=TypeRSwatches;
        const native=await TypeRDesktop.readPreset(kind,meta);
        const bytes=new Uint8Array(await meta.arrayBuffer());
        const original=kind==="ase"||String.fromCharCode(...bytes.slice(0,4))==="ASEF"?sw.fromAse(bytes):sw.fromAco(bytes);
        if(original.skipped!==native.skipped||original.swatches.length!==native.swatches.length)throw Error("Count mismatch");
        const bad=original.swatches.findIndex(({hex,name},i)=>hex!==native.swatches[i].hex||name!==native.swatches[i].name);
        if(bad!==-1)throw Error(JSON.stringify([bad,original.swatches[bad],native.swatches[bad]]));
        const raw=await TypeRDesktop.writePreset("aco",native);
        const expected=sw.acoOf(original.swatches);
        if(!raw||raw.length!==expected.length||!raw.every((x,i)=>x===expected[i]))throw Error("Wrong exported palette");
        return {count:native.swatches.length,skipped:native.skipped};
      },path.extname(name).slice(1));
      colors+=data.count;skipped+=data.skipped;
    });
  };
  for(const [name,data]of values){
    const file=path.join(work.dir,name);fs.writeFileSync(file,data);await check(file);
  }
  for(const file of own){
    const copy=path.join(work.dir,path.basename(file));
    fs.copyFileSync(file,copy);
    await check(copy);
  }
  await t.test("Replace the panel, then import the same set",async()=>{
    await app.pick(path.join(work.dir,"lists.ase"));
    const data=await app.evaluate(async()=>{
      const [h]=await showOpenFilePicker(),meta=await TypeRDesktop.openSource(h);
      const real=TypeRDesktop.readPreset;
      let hits=0;
      TypeRDesktop.readPreset=async(...args)=>{const v=await real(...args);hits++;return v;};
      try{
        const one=await TypeRSwatches.loadFile(meta,true);
        const two=await TypeRSwatches.loadFile(meta,false);
        return [one.added>0,one.skipped>0,two.added,hits];
      }finally{TypeRDesktop.readPreset=real;}
    });
    assert.deepEqual(data,[true,true,0,2]);
  });
  assert.ok(colors>3000&&skipped>300);
  t.diagnostic(JSON.stringify({colors,skipped,bundled:own.length}));
  assert.deepEqual(app.problems,[]);
});
