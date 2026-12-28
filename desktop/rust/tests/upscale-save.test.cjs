"use strict";
const path=require("node:path"),fs=require("node:fs");
const test=require("node:test"),assert=require("node:assert/strict");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {launch,workspace}=require("./driver.cjs");
test("UpscaleR writes identical colour and alpha samples to a granted folder and a returned PNG",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const out=path.join(work.dir,"scaled");
  fs.mkdirSync(out);await app.pick(out);
  const grant=await app.evaluate(()=>TypeRDesktop.upscale.output());
  await t.test("Invalid channels, short read, cancelled output and forged folder do not create a file",async()=>{
    assert.deepEqual(await app.evaluate(async id=>{
      const api=TypeRDesktop.upscale,model={width:4,height:3,pixels:new Uint8Array(48)};
      const tried=async fn=>{try{await fn();return false;}catch{return true;}};
      return [
        await tried(()=>api.saveCanvas(id,"../escape.png",model)),
        await tried(()=>api.saveCanvas("other","page.png",model)),
        await tried(()=>api.saveCanvas(id,"pixel.png",{...model,width:5})),
        await tried(()=>api.saveCanvas(id,"pixel.png",{...model,height:70001})),
        await tried(()=>api.encodeCanvas(model,AbortSignal.abort()))
      ];
    },grant.id),[true,true,true,true,true]);
    assert.deepEqual(fs.readdirSync(out),[]);
  });
  const samples=[[67,49,1],[217,301,2],[793,885,3]];
  if(process.env.TYPER_LARGE_TESTS)samples.push([2800,4096,2]);
  for(const [w,h,kind]of samples){
    await t.test(w+" × "+h+" type "+kind,async()=>{
      const output=await app.evaluate(async ([id,width,height,kind])=>{
        const api=TypeRDesktop.upscale;
        const frame=new OffscreenCanvas(width,height),c=frame.getContext("2d",{willReadFrequently:true});
        const data=c.createImageData(width,height);
        for(let i=0;i<data.data.length;i+=4){
          const n=i>>2,r=n*71&255;
          data.data[i]=r;
          data.data[i+1]=kind===2?r:(3*n+1)&255;
          data.data[i+2]=kind===2?r:(n*5+17)&255;
          data.data[i+3]=kind===2?255:n%256;
        }
        c.putImageData(data,0,0);
        const pic={pixels:c.getImageData(0,0,width,height).data,width,height};
        const name="Page ×2.png";
        const png=await api.encodeCanvas(pic);
        const save=await api.saveCanvas(id,name,pic);
        const sum=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
        return {save,hash:await sum(await png.arrayBuffer()),raw:await sum(pic.pixels)};
      },[grant.id,w,h,kind],60000);
      const bytes=fs.readFileSync(path.join(out,output.save));
      const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
      assert.equal(hash(bytes),output.hash);
      const image=PNG.sync.read(bytes);
      assert.equal(hash(image.data),output.raw);
      assert.deepEqual([image.width,image.height],[w,h]);
    });
  }
  await t.test("Late transparency or colour falls back without consuming UpscaleR's pixels",async()=>{
    const report=await app.evaluate(async()=>{
      await TypeRDesktop.rasterReady;
      const width=701,height=577,offset=16,size=width*height*4;
      const buf=new Uint8Array(size+2*offset).fill(33);
      const pixels=new Uint8ClampedArray(buf.buffer,offset,size);
      const api=TypeRDesktop.upscale;
      const outputs=[];
      for(const [channels,pick] of [[1,0],[1,1],[1,2],[1,3],[2,2],[3,3],[2,null],[3,null],[4,null]]){
        for(let i=0;i<size;i+=4){
          pixels[i]=pixels[i+1]=61;
          pixels[i+2]=channels>2?158:61;
          pixels[i+3]=channels%2?255:154;
        }
        if(pick!=null)pixels[size-4+pick]^=1;
        const copy=buf.slice();
        const png=await api.encodeCanvas({width,height,pixels});
        if(buf.length!==copy.length||buf.some((v,i)=>copy[i]!==v))throw Error("Source changed");
        const {image}=await TypeRDesktop.readPicture(new File([png],"page.png"));
        if(image.width!==width||image.height!==height)throw Error("Dimensions changed");
        outputs.push(image.data.findIndex((v,i)=>v!==pixels[i]));
      }
      return outputs;
    },null,60000);
    assert.deepEqual(report,Array(9).fill(-1));
  });
  assert.equal(fs.readdirSync(out).length,samples.length);
  assert.deepEqual(app.problems,[]);
});
