"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./range-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Color Range preserves Lab samples, colour families, skin, opacity and local clusters",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.rangeSource="+make);
  async function check(opts){
    await t.test(JSON.stringify(opts),async()=>{
      const count=await app.evaluate(opts=>{
        const {settings,source}=window.rangeSource(opts);
        const api=TypeRDesktop,ops=TypeRPhotoshop.ops,original=api.rangeCoverage;
        let calls=0;
        try{
          api.rangeCoverage=undefined;
          const reference=ops.colorRangePreview(source,settings);
          api.rangeCoverage=(...args)=>{
            const out=original(...args);
            if(!out)throw Error("No native result");
            calls++;
            return out;
          };
          const actual=ops.colorRangePreview(source,settings);
          if(reference.length!==actual.length)throw Error("Length changed");
          const at=actual.findIndex((v,i)=>v!==reference[i]);
          if(at>=0)throw Error(JSON.stringify({at,actual:actual[at],expected:reference[at],
            rgba:Array.from(source.image.data.slice(at*4,at*4+4))}));
          return calls;
        }finally{api.rangeCoverage=original;}
      },opts,90000);
      assert.equal(count,1);
    });
  }
  const modes=["sampled","reds","greens","cyans","magentas","blues","yellows","highlights","shadows","midtones","skin"];
  for(const mode of modes){
    for(const [w,h,kind,invert,fuzz]of [[3,1,"comic",true,0],[129,297,"noise",false,39.7],[521,515,"comic",true,160]]){
      await check({w,h,kind,mode,invert,fuzz,mask:!invert});
    }
  }
  for(const points of [0,1,7,128])for(const scale of [1,.124456]){
    await check({w:173,h:231,mode:"sampled",kind:"noise",points,local:110,scale,omit:5,fuzz:121.735,invert:points>1});
  }
  for(const local of [2,6,18,70,102,255,510,612]){
    await check({w:307,h:54,kind:"ties",points:1,local});
  }
  await check({w:219,h:373,kind:"none",invert:true});
  await check({w:355,h:92,kind:"noise",points:3,local:219,omit:1,fuzz:0,mask:true});
  if(process.env.TYPER_LARGE_TESTS){
    for(let i=0;i<8;i++)await check({w:2048,h:1024,kind:"grid",fuzz:135,omit:2,at:i*2097152});
  }
  await t.test("The live marquee intersects the previous selection and survives undo",async()=>{
    const result=await app.evaluate(()=>{
      const {ops,app}=TypeRPhotoshop;
      const {settings,source}=window.rangeSource({w:144,h:98,kind:"ties",points:1,local:110,scale:1});
      const doc=ops.newDocument({name:"color",width:144,height:98,resolution:72,background:"#ffffff"});
      try{
        ops.rectangle(13,15,113,80);
        const ok=ops.colorRange(settings,{data:source.image.data});
        const mask=app.doc.state.selection;
        const values=[[12,16],[13,15],[17,17],[70,72],[114,30],[54,15]].map(([x,y])=>!!ops.selectionContains(x,y));
        const none=ops.colorRange({mode:"sampled",fuzziness:0},{data:source.image.data});
        const preserved=app.doc.state.selection===mask;
        ops.undo();
        return [ok,values,none,preserved,!!ops.selectionContains(74,54)];
      }finally{ops.closeDoc(doc);}
    });
    assert.deepEqual(result,[true,[false,true,true,false,false,false],false,true,true]);
  });
  assert.deepEqual(app.problems,[]);
});
