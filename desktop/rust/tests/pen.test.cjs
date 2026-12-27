"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const make=require("./pen-fixture.cjs");
const {launch,workspace}=require("./driver.cjs");
test("The Pen keeps knots, hit priority and cubic work paths at every zoom",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/pen.js"),"utf8");
  fs.writeFileSync(path.join(dir,"pen.js"),source.replace("window.TypeRPen = {",
    "window.TypeRPen = { hitAt, show, lineOf, squares, anchorOf, flatten, curveOf, segmentsOf,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate("window.penFixture="+make);
  await app.evaluate(()=>{
    const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop,pen=D.pen,tool=TypeRPen;
    if(!pen||!tool.hitAt)throw Error("Missing geometry bridge");
    const doc=ops.newDocument({name:"Paths.psd",width:630,height:960,resolution:72,background:"#ffffff"});
    window.testPen=({seed,zoom,x,y,n,per,pointers})=>{
      const subs=penFixture(seed,n,per);
      ops.setWorkPath({paths:subs});
      Object.assign(doc.view,{zoom,x,y});
      const rect=document.getElementById("stage").getBoundingClientRect();
      let segments=0,knots=0,misses=0,paths=0,points=0,labels=0;
      const events=[];
      for(let i=0;i<pointers;i++){
        const s=i%n,a=subs[s].knots;
        let px=i*57%692-16,py=i*313%648-25;
        if(a.length&&i%4!==0){
          const k=i%a.length;
          px=a[k].points[2]+(i%4===1?0:i%7-3);
          py=a[k].points[3]+(i%4===1?0:i%13-6);
        }
        events.push({clientX:rect.left+x+px*zoom,clientY:rect.top+y+py*zoom,pointerType:["pen","mouse","touch"][i%3]});
      }
      D.pen=null;
      let expected;
      try{expected=events.map(e=>tool.hitAt(e,false));}finally{D.pen=pen;}
      events.forEach((e,i)=>{
        const a=expected[i],b=tool.hitAt(e,false);
        const point=[e.clientX-rect.left,e.clientY-rect.top];
        const raw=pen.pick(subs,point,doc.view,["pen","mouse","touch"].map(k=>({mouse:7,touch:18,pen:11}[k]))[i%3]);
        if(raw===undefined||JSON.stringify(raw)!==JSON.stringify(b))throw Error("Native hit unavailable");
        if(JSON.stringify(a)!==JSON.stringify(b))throw Error("Hit "+i+" "+JSON.stringify([a,b]));
        if(!a)misses++;else if(a.kind==="segment")segments++;else knots++;
      });
      const plain=[],chosen=[],selected=[];
      subs.forEach((sub,s)=>{
        sub.knots.forEach((knot,k)=>{
          if((k+2*s)%5){plain.push(tool.anchorOf(knot));}
          else{chosen.push(tool.anchorOf(knot));selected.push({sub:s,knot:k});}
        });
        if(!sub.knots.length)return;
        for(const tolerance of [.1,.38,1.2]){
          const line=[tool.anchorOf(sub.knots[0])];
          for(let k=0;k<tool.segmentsOf(sub);k++)tool.flatten(tool.curveOf(sub,k),tolerance,line);
          const data=pen.flatten(subs,s,tolerance);
          if(!data||line.length*2!==data.length)throw Error("Length "+s+"/"+tolerance);
          for(let i=0;i<data.length;i++)if(data[i]!==line[i>>1][i&1])throw Error("Curve "+s+"/"+i);
          points+=line.length;paths++;
        }
      });
      const d=tool.lineOf(subs);
      for(const size of [0,5,9]){
        const overlay=pen.overlay(subs,doc.view,size,selected,null,-1);
        for(const [a,b]of [[d,overlay.line],[size?tool.squares(plain,size):"",overlay.plain],[size?tool.squares(chosen,size):"",overlay.chosen]]){
          if(a!==b){
            let i=0;while(i<a.length&&a[i]===b[i])i++;
            throw Error("SVG at "+i+" "+JSON.stringify([a.slice(i,i+50),b.slice(i,i+50)]));
          }
          labels+=a.length;
        }
      }
      return {pointers,segments,knots,misses,paths,points,labels};
    };
  });
  const stats={};
  const large=!!process.env.TYPER_LARGE_TESTS;
  for(let i=0;i<(large?21:8);i++)await t.test("screen geometry "+i,async()=>{
    const r=await app.evaluate(arg=>testPen(arg),{seed:17+i*2233,zoom:[.07,.75,1,1.35,2.5625,5.25,8,33][i%8],
      x:[-212.5,35.125,0][i%3],y:[30.005,-75.12,-230.375][i%3],
      n:i%4===3?46:10,per:i%4===3?91:24,pointers:large?440:153});
    for(const [k,v]of Object.entries(r))stats[k]=(stats[k]||0)+v;
  });
  t.diagnostic(JSON.stringify(stats));
  assert.ok(stats.segments>0&&stats.knots>0&&stats.misses>0);
  await t.test("actual stroke path, history, knot insertion and PSD round trip",async()=>{
    const result=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops,app}=PS,D=TypeRDesktop,pen=D.pen,tool=TypeRPen;
      const doc=ops.newDocument({name:"Trace.psd",width:640,height:460,resolution:72,background:"#ffffff"});
      app.tool="pen";
      const paths=[{open:false,operation:"exclude",knots:[[50,45],[317,45],[317,273],[50,273]].map(([x,y])=>({points:[x,y,x,y,x,y],linked:false}))},
        {open:true,knots:[{points:[44,355,44,355,72,232],linked:true},{points:[337,436,431,343,431,343],linked:true}]}];
      ops.setWorkPath({paths});
      Object.assign(doc.view,{x:10,y:15,zoom:1});
      tool.show();
      const svg=document.querySelector(".pen-line:not(.pen-line--shade)");
      if(!svg||svg.getAttribute("d")!==tool.lineOf(paths))throw Error("Overlay");
      const at=document.getElementById("stage").getBoundingClientRect();
      const e={button:0,pointerType:"mouse",clientX:at.left+142,clientY:at.top+60};
      const pressed=tool.down(e,[132,45],{});
      if(!pressed)throw Error("Add anchor");
      tool.up(pressed,e,[132,45]);
      const added=doc.state.workPath.paths[0].knots.length;
      ops.undo();
      const restored=doc.state.workPath.paths[0].knots.length;
      ops.newLayer("Line");
      const history=doc.historyIndex;
      let count=0;
      D.pen={...pen,flatten(...args){count++;return pen.flatten(...args);}};
      const snapshot=()=>{const c=TypeRApp.flattened(doc,null);return c.getContext("2d").getImageData(0,0,c.width,c.height).data;};
      if(!tool.strokePath())throw Error("No path painted");
      const after=snapshot(),delta=doc.historyIndex-history;
      ops.undo();
      const before=snapshot();
      D.pen=null;
      try{if(!tool.strokePath())throw Error("Web stroke");}finally{D.pen=pen;}
      const legacy=snapshot();
      const blob=new File([await TypeRPSD.write(doc)],"Trace.psd");
      const copy=await ops.readDetached(blob,blob.name);
      const restoredPaths=copy.state.workPath?.paths;
      const saved=restoredPaths?.map(p=>[p.knots.length,!!p.open]);
      ops.dropDetached(copy);
      return {count,added,restored,delta,saved,drawn:after.some((v,i)=>v!==before[i]),same:after.every((v,i)=>v===legacy[i])};
    });
    assert.deepEqual(result,{added:5,restored:4,count:2,delta:1,drawn:true,same:true,saved:[[4,false],[2,true]]});
  });
  assert.deepEqual(app.problems,[]);
});
