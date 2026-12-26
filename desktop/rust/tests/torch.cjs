// Explicit opt-in integration test. Downloads the pinned private Python and
// wheels (roughly 500 MB installed on Apple Silicon), removes them on success.
"use strict";
const path=require("node:path");
const fs=require("node:fs");
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const {launch}=require("./driver.cjs");
const profile=path.resolve(__dirname,"../../test-output/rust/torch");
async function run(){
  const page=await launch({profile});
  try{
    const api=(method,arg,timeout=60000)=>page.evaluate(([method,arg])=>TypeRDesktop.upscale[method](arg),[method,arg],timeout);
    const install=await api("installTorch",false,600000);
    assert.ok(install.torch.ready);
    const dir=install.dir;
    const runtime=fs.readdirSync(dir).find(s=>/^torch-\w{6}$/.test(s));
    assert.ok(runtime);
    const python=path.join(dir,runtime,"python",process.platform==="win32"?"python.exe":"bin/python3");
    // All-zero residual weights on the compact network make its 2x output
    // exactly nearest neighbour. No need for third-party trained weights.
    execFileSync(python,["-I","-B","-c",[
      "import torch",
      "from spandrel.architectures.Compact import Compact",
      "from safetensors.torch import save_file",
      "net = Compact(num_in_ch=3, num_out_ch=3, num_feat=4, num_conv=1, upscale=2)",
      "weights = {key: torch.zeros_like(value) for key,value in net.state_dict().items()}",
      "torch.save(weights,'model.pth')",
      "save_file(weights,'model.safetensors')",
    ].join("\n")],{cwd:profile,timeout:60000});
    for(const suffix of ["pth","safetensors"]){
      const file=path.join(profile,"model."+suffix);
      await page.pick(file);
      const {selected}=await api("addModels");
      const loaded=await api("loadTorch",selected);
      assert.equal(loaded.scale,2);
      assert.ok(["CPU","CUDA","MPS"].includes(loaded.device));
      const size=await page.evaluate(async()=>{
        const width=80,height=64,plane=width*height;
        const words=new Uint16Array(plane*3);
        for(let i=0;i<words.length;i++)words[i]=[0x3800,0x3c00,0x0000][i%3];
        const data=await TypeRDesktop.upscale.cudaTile({width,height,bytes:new Uint8Array(words.buffer)});
        const result=new Uint16Array(data.buffer);
        for(let c=0;c<3;c++)for(let y=0;y<2*height;y++)for(let x=0;x<2*width;x++){
          const src=c*plane+(y>>1)*width+(x>>1),dst=c*plane*4+y*2*width+x;
          if(words[src]!==result[dst])throw Error("Pixel mismatch at "+dst);
        }
        return result.length;
      },null,90000);
      assert.equal(size,61440);
      console.log(suffix,loaded,size);
      await page.evaluate(()=>TypeRDesktop.upscale.stopCuda());
      await api("removeModel",selected);
      fs.unlinkSync(file);
    }
    assert.equal((await api("removeTorch",false)).torch.ready,false);
    assert.equal(fs.existsSync(path.join(dir,runtime)),false);
  }finally{await page.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
