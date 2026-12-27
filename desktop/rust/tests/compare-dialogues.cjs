// Compare both saved composites, reopen each PSD in the other process,
// then replace the text, undo, redo and save a second time.
"use strict";
const path=require("node:path"),assert=require("node:assert/strict");
const {PNG}=require(path.resolve(path.dirname(require.resolve("playwright-core/package.json")),"lib/utilsBundle.js"));
const {start}=require("../benchmarks/common.cjs");
const {launch,workspace}=require("./driver.cjs");
const {jobs,write,inspect,edit}=require("./dialogues.cjs");
async function run(target,action){
 const work=workspace();
 const app=await (target==="rust"&&!process.env.TYPER_BENCH_RELEASE?launch(work):start(target,work.profile));
 try{
   const result=await action(app);
   assert.deepEqual(app.problems,[]);
   return result;
 }finally{await app.close();work.remove();}
}
(async()=>{
  const keys=["electron","rust"];
  const pages={};
  for(const key of keys)pages[key]=await run(key,async app=>{
    const out=[];
    for(const outlined of [false,true])out.push(await app.evaluate(write,{jobs,outlined},90000));
    return out;
  });
  const result=[];
  for(const [k,target]of keys.entries()){
    const source=pages[keys[1-k]];
    await run(target,async app=>{
      for(const page of source){
        const read=await app.evaluate(inspect,page.psd,90000);
        assert.equal(read.length,page.info.length);
        for(const [i,row]of read.entries()){
          const ref=page.info[i];
          assert.deepEqual(row.slice(0,3),ref.slice(0,3));
          assert.ok(row[5]);
          for(const j of [3,4])for(const [col,v]of row[j].entries())
            assert.ok(Math.abs(v-ref[j][col])<.01);
        }
        const updated=await app.evaluate(edit,page.psd,90000);
        assert.equal(updated.length,read.length);
      }
    });
  }
  for(const [mode,b]of pages.rust.entries()){
    const a=pages.electron[mode];
    assert.deepEqual(a.info.map(row=>row.slice(0,3)),b.info.map(row=>row.slice(0,3)));
    assert.equal(a.info.length,jobs.length);
    assert.deepEqual(b.drawn.sort(),b.info.map(r=>r[0]).sort());
    assert.deepEqual([a.w,a.h],[b.w,b.h]);
    const pixels=[a,b].map(p=>PNG.sync.read(Buffer.from(p.png,"base64")).data);
    const cw=b.w/2,ch=b.h/Math.ceil(jobs.length/2);
    assert.ok(Number.isInteger(cw)&&Number.isInteger(ch));
    for(const [i,row]of b.info.entries()){
      const from=Math.floor(i/2)*ch*b.w+i%2*cw;
      assert.ok(from+(ch-1)*b.w+cw<=b.w*b.h);
      let worst=0,ink=0,mass=0,difference=0,count=0;
      for(let y=0;y<ch;y++)for(let x=0;x<cw;x++){
        const at=(from+y*b.w+x)*4;
        for(let c=0;c<3;c++){
          const l=pixels[0][at+c],r=pixels[1][at+c];
          if(l===255&&r===255)continue;
          count++;
          difference+=Math.abs(l-r);
          ink+=255-l;
          mass+=l-r;
          worst=Math.max(worst,Math.abs(l-r));
        }
      }
      assert.ok(ink>0&&count>0);
      assert.equal(row[4].length,a.info[i][4].length);
      const advance=Math.max(...row[4].map((width,j)=>Math.abs(width-a.info[i][4][j])));
      const anchor=Math.max(...row[3].map((x,j)=>Math.abs(x-a.info[i][3][j])));
      result.push({outlined:!!mode,layer:row[0],mean:difference/count,ink:100*mass/ink,worst,advance,anchor});
    }
  }
  if(process.env.TYPER_TEXT_REPORT)require("node:fs").writeFileSync(process.env.TYPER_TEXT_REPORT,JSON.stringify(result,null,2));
  for(const [metric,tolerance]of Object.entries({advance:.001,anchor:.001,mean:2,ink:1})){
    const max=Math.max(...result.map(t=>Math.abs(t[metric])));
    console.log(metric,max);
    assert.ok(max<tolerance,JSON.stringify(result.find(t=>Math.abs(t[metric])>=tolerance)));
  }
  console.log(result.length,"matching dialogue layers, both export directions");
})().catch(err=>{console.error(err);process.exitCode=1;});
