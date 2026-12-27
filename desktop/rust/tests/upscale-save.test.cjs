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
  assert.equal(fs.readdirSync(out).length,samples.length);
  assert.deepEqual(app.problems,[]);
});
