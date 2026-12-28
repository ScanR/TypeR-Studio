"use strict";
// Replay only Electron's evaluate() results. Keep exercising Rust in its
// own webview, with the original assertions, one real image at a time.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),z=require("node:zlib");
const hash=data=>require("node:crypto").createHash("sha256").update(data).digest("hex");
async function reference(connect,suite,args){
  if(!args.length)return connect();
  const [mode,dir]=args;
  if(args.length!==2||!dir||!["--record","--compare"].includes(mode))
    throw Error("Use --record <new directory> or --compare <directory>");
  const index=path.join(dir,"reference.json"),record=mode==="--record";
  const entries=[];
  let app,expected;
  if(record){
    fs.mkdirSync(dir);
    app=await connect();
  }else{
    const meta=JSON.parse(fs.readFileSync(index,"utf8"));
    assert.equal(meta.suite,suite);
    expected=meta.entries;
    console.log("Electron reference",meta.platform,meta.arch,expected.length,"samples");
  }
  return {
    problems:app?.problems||[],
    async evaluate(fn,arg,timeout){
      const i=entries.length,file=path.join(dir,i+".json.gz");
      const input=hash(JSON.stringify([String(fn),arg]));
      let output;
      if(record){
        const result=await app.evaluate(fn,arg,timeout);
        output=z.gzipSync(JSON.stringify(result),{level:1});
        fs.writeFileSync(file,output,{flag:"wx"});
        entries.push({input,hash:hash(output)});
        return result;
      }
      assert.equal(expected[i]?.input,input,"Different Electron fixture "+i);
      output=fs.readFileSync(file);
      assert.equal(hash(output),expected[i].hash,"Damaged Electron fixture "+i);
      entries.push(expected[i]);
      return JSON.parse(z.gunzipSync(output,{maxOutputLength:128*1024*1024}));
    },
    complete(){
      if(record){
        assert.deepEqual(app.problems,[]);
        fs.writeFileSync(index,JSON.stringify({suite,platform:process.platform,arch:process.arch,entries}),{flag:"wx"});
      }else assert.equal(entries.length,expected.length,"Incomplete Electron replay");
    },
    close:async()=>app?.close()
  };
}
async function start(target,profile){
  const connect=()=>require("../benchmarks/common.cjs").start(target,profile);
  return target==="electron"?reference(connect,path.basename(process.argv[1]),process.argv.slice(2)):connect();
}
module.exports={start,reference};
