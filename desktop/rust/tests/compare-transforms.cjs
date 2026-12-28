"use strict";
// Compare the transformed layer itself, including hidden alpha and
// default mask colour. Normalize to visible, premultiplied components.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
const {start}=require("./reference.cjs");
const {matrixCases,edgeCases,transform}=require("./transform.cjs");
const large=!!process.env.TYPER_LARGE_TESTS;
const specs=["flat","bars","color","alpha"].flatMap(kind=>matrixCases.map(([name,matrix])=>({w:83,h:67,kind,name,matrix})));
specs.push(...["crop","mask","black"].flatMap(mode=>matrixCases.map(([name,matrix])=>({w:83,h:67,kind:mode==="crop"?"color":"alpha",name,matrix,mask:mode!=="crop",white:mode==="mask",crop:5,offset:[-12,7],mode}))),
 ...[[1.1,.4,0,1.1],[1.2,.3,-.03,1.26],[1,.3,-.3,1],[1.0001,0,0,1.0001],[.99999,.01,-.01,.99999],[0,3,-2,0],[1.7,-.04,.02,1],[.2,1.22,-1.2,1.05],[.3,.91,-1.1,.87],[1,1,-1,1],[.9,.9,-.9,.9],[1.1,0,0,1],[1.00001,0,0,1.6],[1.01,0,0,1.01],[1.12,-.2,.95,1.28],[2,-.8,1,1.02],[1.25001,0,0,.8],[.87,-.71,.71,.87]].map(([a,b,c,d],i)=>({w:83,h:67,kind:"color",matrix:[a,b,c,d,4.5,50.2],name:"case"+i})),
 ...["grid","bars"].flatMap(kind=>[["slant",[1,.3,0,1,0,0]],["tilt",[1,.8,0,1,0,0]],["skew",[1.2,.9,0,1.3,1,0]],["mask",[1,.4,.7,1,0.28,.65]]].map(([name,matrix])=>({w:131,h:79,kind,matrix,name}))),
 ...Array.from({length:132},(_,i)=>{
 const s=i*0.3057,turn=(i*17%19-9)*Math.PI/18+.009,i0=i%4;
 const width=67+(i*29%60),height=34+(i*47%70);
 const a=[.12,.51,.73,1,1.03,1.45,2,2.38][i%8]*([3,5,8,11].includes(i%13)?-1:1);
 const b=[.19,.53,.9,1,1.18,1.8,2.5][(i*5)%7]*([2,4,10].includes(i%11)?-1:1);
 const skew=i%3===0?0:Math.sin(s)*.54;
 const t=(i%7===1?Math.round(turn/(Math.PI/2))*Math.PI/2:turn);
 const matrix=[Math.cos(t)*a,Math.sin(t)*a,-Math.sin(t+skew)*b,Math.cos(t+skew)*b,(Math.sin(i)*300)%152,Math.cos(i)*(-51)];
 return {w:width,h:height,matrix,kind:["lines","alpha","color","flat"][i0],name:"f"+i,offset:[i%11-6,i%7-4],crop:i%5,mask:i%5===3,white:i%2===0};
}));
specs.push(...edgeCases.map(({spec})=>spec),
  {name:"turned crop",kind:"alpha",w:101,h:79,crop:4,matrix:[0,-1.3,-1.3,0,98,126.6]},
  {name:"inverted crop",kind:"alpha",w:101,h:79,crop:4,matrix:[-1.3,0,0,-1.3,126.6,98]});
if(large){
  specs.push(
    {name:"translated turn",kind:"grid",w:1013,h:1301,offset:[-127,347],matrix:[0,-1.3,1.3,0,-737.9,71.3]},
    {name:"thin corner",kind:"lines",w:1013,h:1301,offset:[-127,347],matrix:[.55,.5,.5,.499,7,-90]},
    {name:"tilted corner",kind:"flat",w:1281,h:1117,matrix:[.639393392,.392015422,.473898606,.528696615,.661291277,.634480942]});
  for(const [name,w,h,kind,crop]of [
    ["down",1600,2400,"lines",0],["tight",1800,2400,"color",11],
    ["swivel",1300,1840,"alpha",7],["diagonal",1281,1517,"bars",0],
    ["stretch",1328,1752,"color",3],["zoom",907,1329,"alpha",0]
  ])specs.push({name,w,h,kind,crop,matrix:matrixCases.find(c=>c[0]===name)[1],large:true});
}
function diff(before,after){
  assert.equal(after.length,before.length);
  const component=(p,i)=>i%4===3?p[i]:Math.round(p[i]*p[(i&~3)+3]/255);
  let total=0,max=0,beyond=0,different=0;
  for(let i=0;i<before.length;i++){
    const d=Math.abs(component(after,i)-component(before,i));
    total+=d;if(d)different++;
    max=Math.max(max,d);if(d>2)beyond++;
  }
  return {bytes:before.length,max,total,mean:total/before.length,beyond,different};
}
(async()=>{
  const results=[],base=workspace();
  try{
    const boxes=[];
    for(const name of ["electron","rust"]){
      const work=workspace();let page;
      try{
        page=name==="rust"&&!process.env.TYPER_BENCH_RELEASE?await launch(work):await start(name,work.profile);
        for(const [i,spec]of specs.entries()){
          const {image,part,box,handled}=await page.evaluate(transform,spec,60000);
          const file=path.join(base.dir,i+".rgba");
          const pixels=Buffer.from(image,"base64");
          if(name==="electron"){
            boxes.push({part,box});fs.writeFileSync(file,pixels);continue;
          }
          assert.equal(handled,spec.mask?2:1,JSON.stringify(spec));
          assert.deepEqual({part,box},boxes[i],JSON.stringify(spec));
          const row=diff(fs.readFileSync(file),pixels);
          const exact=["identity","clockwise","flip","rotate180"].includes(spec.name);
          const good=exact?row.max===0:row.max<=18&&row.mean<.8;
          if(!good)console.error(JSON.stringify({spec,...row}));
          results.push({spec,...row,good});
        }
        assert.deepEqual(page.problems,[]);
        page.complete?.();
      }finally{if(page)await page.close();work.remove();}
    }
    const sum=k=>results.reduce((a,r)=>a+r[k],0);
    const cover={cases:results.length,channels:sum("bytes"),different:sum("different"),
      peak:Math.max(...results.map(row=>row.max)),mean:sum("total")/sum("bytes"),overTwo:sum("beyond")};
    console.log(JSON.stringify(cover));
    fs.mkdirSync("reports",{recursive:true});
    fs.writeFileSync("reports/transforms.json",JSON.stringify({cover,results},null,2)+"\n");
    assert.ok(cover.mean<.1&&results.every(r=>r.good));
  }finally{base.remove();}
})().catch(err=>{console.error(err);process.exitCode=1;});
