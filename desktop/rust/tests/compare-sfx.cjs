"use strict";
const assert=require("node:assert/strict");
const recipe=require("./sfx-fixture.cjs");
const {start,workspace}=require("../benchmarks/common.cjs");
const {launch}=require("./driver.cjs");
function cases(make){
  const PS=TypeRPhotoshop,S=TypeRSFX;
  const doc=PS.ops.addDoc({name:"Letters",path:"new://effects",width:1440,height:2240,resolution:212,layers:[]});
  try{
    const rows=[];
    for(const kind of ["line","wave","vertical","stairs","arc","circle","free"]){
      for(const i of [0,1,2,3,4,5,6]){
        const r=make(S,kind,"WHA-BOOOOOOOOOOOOM!!",i);
        const {letters,guide}=S.layoutOf(r);
        rows.push({kind,i,guide,letters:letters.map(l=>({ch:l.ch,size:l.size,center:l.center,rot:l.rot}))});
      }
    }
    return rows;
  }finally{PS.ops.closeDoc(doc);}
}
(async()=>{
  const results={};
  for(const name of ["electron","rust"]){
    const work=workspace();let page;
    try{
      page=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(name,work.profile);
      results[name]=await page.evaluate("("+cases+")("+recipe+")");
      assert.deepEqual(page.problems,[]);
    }finally{if(page)await page.close();work.remove();}
  }
  const peak={center:0,size:0,turn:0,guide:0};
  const distance=([x,y],[a,b])=>Math.hypot(x-a,y-b);
  let letters=0;
  for(const [index,before]of results.electron.entries()){
    const after=results.rust[index];
    assert.equal(before.kind,after.kind);assert.equal(before.letters.length,after.letters.length);
    for(const [i,p]of before.guide.entries())peak.guide=Math.max(peak.guide,distance(p,after.guide[i]));
    for(const [i,a]of before.letters.entries()){
      const b=after.letters[i];letters++;
      assert.equal(a.ch,b.ch);
      peak.size=Math.max(peak.size,Math.abs(a.size-b.size));
      const d=(a.rot-b.rot)*Math.PI/180;
      peak.turn=Math.max(peak.turn,Math.abs(Math.atan2(Math.sin(d),Math.cos(d))*180/Math.PI));
      peak.center=Math.max(peak.center,distance(a.center,b.center));
    }
  }
  console.log(results.electron.length,"paths",letters,"letters",peak);
  assert.ok(Object.values(peak).every(x=>x<0.001));
})().catch(err=>{console.error(err);process.exitCode=1;});
