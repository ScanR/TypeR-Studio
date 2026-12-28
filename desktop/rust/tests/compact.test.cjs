"use strict";
const path=require("node:path"),fs=require("node:fs");
const test=require("node:test"),assert=require("node:assert/strict");
const {launch,workspace}=require("./driver.cjs");
test("Canvas transport only drops exactly redundant channels",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const source=fs.readFileSync(path.resolve(__dirname,"../bridge/raster.js"),"utf8");
  const engine=fs.readFileSync(path.resolve(__dirname,"../bridge/engine.js"),"utf8");
  const retire=engine.slice(engine.indexOf("function retirePixels("),engine.indexOf("function sendCanvas("));
  assert.match(retire,/function retirePixels\(/);
  const code=retire+source.slice(source.indexOf("compactCanvas=("),source.indexOf("// Pixels are already in RGBA"));
  for(const scalar of [true,false]){
    await t.test(scalar?"portable":"SIMD if available",async()=>{
      const output=await app.evaluate(async({code,scalar})=>{
        const wasm=await __typerTestCall("raster",{scalar});
        if(!WebAssembly.validate(wasm)&&!scalar)return null;
        const api=(await WebAssembly.instantiate(wasm,{math:Math})).instance.exports;
        const pack=Function("planes","bytes","\"use strict\";let compactCanvas,expandPicture,supportsCompactPicture,drawPicture;const raster=true;"+code+"\nreturn Object.assign(compactCanvas,{expandPicture});")(
          ()=>api,(api,p,n)=>new Uint8Array(api.memory.buffer,p,n));
        const count=65536*4;
        let bytes=0;
        for(let tail=0;tail<32;tail++){
          const n=count+tail;
          const all=new Uint8ClampedArray(n*4+5);
          const data=all.subarray(5);
          for(let mode=1;mode<=4;mode++){
            for(let i=0;i<n;i++){
              const v=i*157%253;
              data[i*4]=v;
              data[i*4+1]=mode<=2?v:i%127;
              data[i*4+2]=mode<=2?v:i%235;
              data[i*4+3]=mode%2?255:(i*17)%256;
            }
            const result=pack(data);
            if((result?.channels||4)!==mode)throw Error([tail,mode,result?.channels]);
            if(mode<=3){
              if(result.data.length!==mode*n)throw Error("truncated");
              for(let i=0,j=0;i<n;i++){
                for(let k=0;k<mode;k++){
                  const offset=4*i+(mode===2&&k===1?3:k);
                  if(result.data[j++]!==data[offset])throw Error([tail,mode,i,k]);
                }
              }
              const expanded=pack.expandPicture(result.data,n);
              const original=new Uint32Array(data.slice().buffer),actual=new Uint32Array(expanded.buffer);
              for(let i=0;i<original.length;i++)if(original[i]!==actual[i])throw Error("round trip "+[mode,i]);
              bytes+=result.data.length;
              if(mode===3)data[data.length-1]=151;
              else data[data.length-2]=data[data.length-2]^1;
              if(pack(data))throw Error("late colour or opacity discarded");
              if(data.length!==4*n||result.data.length!==mode*n)throw Error("public pixels detached");
            }
          }
        }
        return bytes;
      },{scalar,code},80000);
      if(output===null)return t.diagnostic("SIMD unsupported in this WebView");
      assert.equal(output,(32*65536*4+31*16)*6);
    });
  }
  for(const kind of ["mono","opacity","palette","rgb","rgba","late-alpha","late-tint"]){
    await t.test(kind+" preserves the original and the complete PNG file",async()=>{
      const same=await app.evaluate(async kind=>{
        const width=771,height=433;
        const pixels=new Uint8ClampedArray(width*height*4);
        for(let i=0;i<width*height;i++){
          const r=i*57%229;
          const color=kind==="rgb"||kind==="rgba",opacity=kind==="rgba"||kind==="opacity";
          const a=kind==="palette"?r:opacity?(i*17)%251:255;
          pixels[i*4]=r;pixels[i*4+1]=color?i%179:r;pixels[i*4+2]=color?i%199:r;pixels[i*4+3]=a;
        }
        if(kind==="late-alpha")pixels[pixels.length-1]=179;
        if(kind==="late-tint")pixels[pixels.length-3]^=1;
        const orig=pixels.slice(),api=TypeRDesktop;
        const raw=await __typerTestCall("encode/canvas",{width,height},orig);
        const packed=await api.upscale.encodeCanvas({width,height,pixels});
        const data=new Uint8Array(await packed.arrayBuffer());
        const input=new Uint8Array(raw);
        if(data.length!==input.length||!data.every((v,i)=>v===input[i]))return "PNG";
        if(!orig.every((v,i)=>pixels[i]===v))return "modified";
        const read=await TypeRDesktop.readPicture(new File([packed],"image.png"));
        if(!read||!read.image.data.every((v,i)=>v===orig[i]))return "reopened";
        const narrow=new Uint8Array(await __typerTestCall("decode/picture",{compact:true},data));
        const count=(narrow.byteLength-16)/(width*height);
        const expected={mono:1,opacity:2,palette:4,rgb:3,rgba:4,"late-alpha":4,"late-tint":3};
        if(count!==expected[kind])return [kind,count,expected[kind]];
        return "identical";
      },kind);
      assert.equal(same,"identical");
    });
  }
  assert.deepEqual(app.problems,[]);
});
