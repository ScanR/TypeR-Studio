"use strict";
const path=require("node:path"),fs=require("node:fs"),test=require("node:test");
const assert=require("node:assert/strict"),crypto=require("node:crypto");
const {PNG,jpegjs}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {launch,workspace}=require("./driver.cjs");
const {prepare}=require("./chapter.cjs");
const {names,makePictures}=require("./pictures.cjs");
const {crc32}=require("./zip-fixture.cjs");
const hash=b=>crypto.createHash("sha256").update(b).digest("hex");
function be32(v){const b=Buffer.alloc(4);b.writeUInt32BE(v);return b;}
function be16(v){const b=Buffer.alloc(2);b.writeUInt16BE(v);return b;}
function segment(marker,bytes){return Buffer.concat([Buffer.from([255,marker]),be16(bytes.length+2),bytes]);}
function exif(orientation,unit=2){
  return Buffer.concat([Buffer.from("MM\0*"),be32(8),be16(3),
    be16(0x112),be16(3),be32(1),be16(orientation),be16(0),
    be16(0x11a),be16(5),be32(1),be32(50),
    be16(0x128),be16(3),be32(1),be16(unit),be16(0),be32(0),be32(300),be32(1)]);
}
function chunk(name,data){
  const payload=Buffer.concat([Buffer.from(name),data]);
  return Buffer.concat([be32(data.length),payload,be32(crc32(payload))]);
}
function pngExtra(png,...parts){return Buffer.concat([png.subarray(0,33),...parts,png.subarray(33)]);}
test("JPEG, PNG and WebP sources",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const dir=path.join(work.dir,"images");fs.mkdirSync(dir);
  await prepare(app,"rust",dir);
  const w=301,h=199;
  const rgba=Buffer.alloc(4*w*h);
  for(let i=0;i<rgba.length;i+=4){
    rgba[i]=(i>>2)&255;rgba[i+1]=(i>>>4)^155;rgba[i+2]=i%63;rgba[i+3]=255;
  }
  const image={data:rgba,width:w,height:h};
  const jpg=jpegjs.encode(image,89).data;
  const png=PNG.sync.write(image);
  const tag=(...parts)=>Buffer.concat([jpg.subarray(0,2),...parts,jpg.subarray(2)]);
  const ex=orientation=>segment(0xe1,Buffer.concat([Buffer.from("Exif\0\0"),exif(orientation)]));
  const adobe=segment(0xed,Buffer.concat([Buffer.from("Photoshop 3.0\0"+"8BIM"),be16(1005),be16(0),be32(16),be32(450*65536),Buffer.alloc(12)]));
  await app.evaluate(()=>{
    window.openPicture=async name=>{
      const PS=TypeRPhotoshop;
      const h=await benchDirectory.getFileHandle(name);
      const f=await h.getFile();
      const ppi=await PS.imageResolution(f);
      const raw=await TypeRDesktop.readPicture(f);
      const bitmap=raw?.image.data;
      const hash=async b=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",b))].map(v=>v.toString(16).padStart(2,"0")).join("");
      const result={fast:!!raw,ppi,raw:bitmap?await hash(bitmap):null};
      const actual=await TypeRDesktop.openSource(h);
      const doc=await PS.ops.openBlob(actual,name,undefined,h);
      try{
        const layer=doc.state.layers[0];
        const detached=await PS.ops.readDetached(actual,name);
        try{
          const pixels=canvas=>canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
          const a=pixels(layer.bitmap),b=pixels(detached.state.layers[0].bitmap);
          let changed=0,maximum=0;
          for(let i=0;i<a.length;i++){if(a[i]!==b[i])changed++;maximum=Math.max(maximum,Math.abs(a[i]-b[i]));}
          const live=await hash(a);
          return {...result,live,same:live===await hash(b),changed,maximum,
            size:[doc.width,doc.height],dpi:[doc.resolution,detached.resolution],bg:layer.isBackground};
        }finally{PS.ops.dropDetached(detached);}
      }finally{PS.ops.closeDoc(doc);}
    };
  });
  for(const [name,bytes,dpi,fast=true,shape=[w,h]] of [
    ["plain.jpg",jpg,null],
    ["exif.jpg",tag(ex(1)),300],
    ["rotated.jpg",tag(ex(6)),300,false,[h,w]],
    ["photoshop.jpg",tag(ex(1),adobe),450],
    ["thumb.jpg",tag(segment(0xe1,Buffer.concat([Buffer.from("Exif\0\0"),exif(1,3)]))),762],
    ["standard.png",png,null],
    ["print.png",pngExtra(png,chunk("pHYs",Buffer.concat([be32(11811),be32(11811),Buffer.from([1])]))),300],
    ["photo.png",pngExtra(png,chunk("eXIf",exif(1))),300],
    ["gamma.png",pngExtra(png,chunk("gAMA",be32(100000))),null],
    ["xmp.png",pngExtra(png,chunk("iTXt",Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<tiff:XResolution>72/1</tiff:XResolution>'))),72,false]
  ]){
    await t.test(name,async()=>{
      fs.writeFileSync(path.join(dir,name),bytes);
      const r=await app.evaluate(name=>openPicture(name),name);
      assert.equal(r.fast,fast);
      assert.equal(r.ppi,dpi);
      assert.deepEqual(r.size,shape);
      assert.ok(r.same&&r.bg,JSON.stringify(r));
      assert.deepEqual(r.dpi,[dpi||72,dpi||72]);
      if(name==="gamma.png"){
        const linear=Buffer.from(rgba.map((v,i)=>{
          const f=v/255;
          return i%4===3?v:Math.round(255*(f<=.0031308?12.92*f:1.055*f**(1/2.4)-.055));
        }));
        assert.equal(r.raw,hash(linear));
      }else if(fast&&name.endsWith(".png"))assert.equal(r.raw,hash(rgba));
    });
  }
  await t.test("Lossless WebP, opacity, palette and photographic sources",async()=>{
    await app.evaluate(makePictures,{names,width:w,height:h});
    for(const name of names){
      const r=await app.evaluate(name=>openPicture(name),name);
      assert.deepEqual(r.size,[w,h]);
      assert.ok(r.same&&r.bg,name);
      if(name.endsWith(".webp"))assert.ok(r.fast,name);
      if(name.endsWith(".png")&&r.fast)assert.equal(r.raw,hash(PNG.sync.read(fs.readFileSync(path.join(dir,name))).data));
    }
  });
  await t.test("Large RGBA scans preserve grayscale, hidden colour and the very last alpha",async()=>{
    const width=1151,height=939,count=width*height;
    const data=Buffer.alloc(4*count);
    for(let i=0;i<count;i++){
      const shade=(i*757+(i/width|0))&255;
      data[4*i]=data[4*i+1]=data[4*i+2]=shade;
      data[4*i+3]=255;
    }
    for(const mode of ["paper","edge","alpha","hidden"]){
      const name="grayscale-"+mode+".png";
      if(mode==="edge")data[data.length-1]=254;
      if(mode==="alpha")for(let i=3;i<data.length;i+=4)data[i]=(i>>>6)&255;
      if(mode==="hidden"){data[data.length-1]=0;data[data.length-2]^=127;}
      fs.writeFileSync(path.join(dir,name),PNG.sync.write({width,height,data},{filterType:2,colorType:6}));
      const result=await app.evaluate(name=>openPicture(name),name);
      assert.equal(result.raw,hash(data),mode);
      assert.ok(result.same&&result.bg,mode);
      assert.deepEqual(result.size,[width,height]);
    }
  });
  await t.test("A moved original cannot overwrite the bytes captured by an earlier selection",async()=>{
    const file=path.join(dir,"standard.png");
    await app.evaluate(async()=>{
      const h=await benchDirectory.getFileHandle("standard.png");
      window.chosen=await h.getFile();
    });
    fs.writeFileSync(file,"now changed");
    const result=await app.evaluate(async()=>{
      const direct=await TypeRDesktop.readPicture(chosen);
      const doc=await TypeRPhotoshop.ops.readDetached(chosen,chosen.name);
      try{return [!direct,doc.width,doc.height];}
      finally{TypeRPhotoshop.ops.dropDetached(doc);}
    });
    assert.deepEqual(result,[true,w,h]);
  });
  await t.test("Malformed data is rejected without terminating the application",async()=>{
    for(const data of [jpg.subarray(0,40),png.subarray(0,77),Buffer.from("RIFF\0\0\0\0WEBP"),tag(segment(0xe2,Buffer.from("ICC_PROFILE\0\x01\x01x","latin1")))]){
      const ok=await app.evaluate(async bytes=>{
        try{await __typerTestCall("decode/picture",{},Uint8Array.from(bytes));return false;}
        catch{return true;}
      },[...data]);
      assert.equal(ok,true);
    }
    assert.ok(await app.evaluate(()=>!!window.TypeRApp));
  });
  assert.deepEqual(app.problems,[]);
});
