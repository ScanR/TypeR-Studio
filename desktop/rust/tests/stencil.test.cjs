"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./rings-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("Selection arithmetic, off-page moves and cropped work paths",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.ringFixture="+make);
  async function check(opts){
    await t.test(JSON.stringify(opts),async()=>{
      const count=await app.evaluate(opts=>{
        const {w,h,kind}=opts,api=TypeRDesktop,{ops}=TypeRPhotoshop;
        const native=api.selectionMask,edge=api.selectionRings;
        const doc=ops.newDocument({name:"Selection",width:w,height:h,resolution:72,background:"#ffffff"});
        const calls=new Set();
        const run=use=>{
          api.selectionRings=use?edge:null;
          api.selectionMask=use?(...args)=>{
            const out=native(...args);
            if(out===undefined)throw Error("Non-native "+args[0]);
            calls.add(args[0]);
            return out;
          }:null;
          const rows=[];
          const snapshot=()=>{
            const s=doc.state.selection;
            rows.push(s?{header:JSON.stringify([s.source,s.bounds,s.rings]),
              mask:ops.selectionFullMask(s,doc),original:s.mask?.data}:null);
          };
          const dx=Math.round(w*.4),dy=Math.round(h*.25);
          const base=ringFixture(opts);
          // The source may contain 255 or a different non-zero value.
          for(let i=0;i<base.length;i++)if(base[i])base[i]=1+(i%255);
          const clipped=ops.fullMaskSelection(base,"wand");
          ops.quietSelection(clipped,"Select");
          snapshot();
          const input=ops.maskSelection(base,w,h,-dx,dy);
          const full=ops.maskSelection(base,w,h,dx,-dy);
          for(const mode of ["add","subtract","intersect"]){
            ops.quietSelection(input,"Mask");
            ops.userSelection(full,"Mask",mode);
            snapshot();
            ops.quietSelection(input,"Mask");
            ops.rectangle(1,1,w-2,h-2,mode);
            snapshot();
            ops.rectangle(1,1,w-2,h-2);
            ops.userSelection(full,"Mask",mode);
            snapshot();
          }
          ops.quietSelection(input,"Mask");
          ops.invert();snapshot();
          ops.nudgeSelection(-w-12,h);ops.invert();snapshot();
          ops.ellipse(1.33,-1.25,w-1,h+.25);snapshot();
          ops.lasso([[2,3],[w+7,2],[w*.3,h-2],[-9,h*.2]],"subtract");snapshot();
          if(doc.state.selection){ops.grow(2.5);snapshot();ops.grow(-1.25);snapshot();}
          ops.rectangle(1,3,w-1,h-2);
          const last=doc.state.selection;
          const data=new Uint8ClampedArray(w*h*4);
          for(let i=0;i<w*h;i++)data.set([i%221,5+(i%237),114,255],i*4);
          ops.colorRange({mode:"highlights",fuzziness:110},{data});snapshot();
          ops.undo();
          if(doc.state.selection!==last)throw Error("Undo failed");
          ops.redo();snapshot();
          return rows;
        };
        try{
          const expected=run(false),actual=run(true);
          if(actual.length!==expected.length)throw Error("Length changed");
          for(let i=0;i<expected.length;i++){
            const a=actual[i],b=expected[i];
            if(a===b)continue;
            if(a?.header!==b?.header)throw Error("Bounds or rings at step "+i+" "+a?.header.slice(0,100)+" / "+b?.header.slice(0,100));
            for(const field of ["mask","original"]){
              const x=a[field],y=b[field];
              if(x===y)continue;
              const j=x.findIndex((v,k)=>y[k]!==v);
              if(x.length!==y.length||j>=0)throw Error("Mask "+i+" "+field+" @"+j+" "+x[j]+" expected "+y[j]);
            }
          }
          return [...calls];
        }finally{api.selectionMask=native;api.selectionRings=edge;ops.closeDoc(doc);}
      },opts,90000);
      for(const op of ["crop","invert","full","add","subtract","intersect","alpha","grow","threshold"])
        assert.ok(count.includes(op),op+" never called");
    });
  }
  for(const kind of ["comic","star","saddle","cross","ladder","noise","dots","full","empty"]){
    for(const [w,h]of [[27,29],[198,119],[359,451]])await check({w,h,kind});
  }
  if(process.env.TYPER_LARGE_TESTS)await check({w:1161,h:1513,kind:"comic"});
  assert.deepEqual(app.problems,[]);
});
