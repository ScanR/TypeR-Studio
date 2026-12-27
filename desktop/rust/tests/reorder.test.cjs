"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {launch,workspace}=require("./driver.cjs");
async function plans(big){
  const PS=TypeRPhotoshop,D=TypeRDesktop,native=D.layerTree;
  await D.layoutReady;
  let seed=12798;
  const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const total={plans:0,copies:0,expanded:0,moves:0,cycles:0,forbidden:0,placements:0,clipped:0};
  const traced=new WeakSet();
  function index(...args){
    const tree=native(...args);
    if(!tree||traced.has(tree))return tree;
    traced.add(tree);
    const {drop,expand}=tree;
    tree.drop=(...args)=>{
      const result=drop(...args);
      if(result===undefined)throw Error("No native drop");
      total.plans++;
      return result;
    };
    tree.expand=(...args)=>{
      const result=expand(...args);
      if(!result)throw Error("No native selection");
      total.expanded++;
      return result;
    };
    return tree;
  }
  for(let trial=0;trial<(big?256:35);trial++){
    const n=28+rand(100),folders=[],stack=[];
    for(let i=0;i<n;i++){
      const folder=i===1||i>1&&rand(6)===0;
      const group=i<2||!folders.length||rand(4)===0?null:folders[rand(folders.length)].id;
      const layer={id:trial%7===1?"lyr"+i:PS.newId(),name:"Row "+i,kind:folder?"group":"raster",isBackground:!i,group,
        clipping:!folder&&!!i&&rand(2)===0,visible:rand(11)>0,open:!!rand(5),opacity:rand(100)/100,
        locked:!rand(13),locks:{position:!rand(9)},link:rand(7)?undefined:"relation"+rand(4),clean:i%2===0,
        raw:i%4?undefined:{flags:i%3,marker:"custom",id:i},blend:folder?"pass through":"normal"};
      if(folder)folders.push(layer);
      stack.push(layer);
    }
    for(let i=2;i<n;i++){
      const j=rand(i)+1;
      [stack[i],stack[j]]=[stack[j],stack[i]];
    }
    const original=new Map(stack.map(l=>[l.id,l]));
    const summarize=plan=>{
      if(!plan)return null;
      const redirects=new Map();
      for(const row of plan.layers)if(!original.has(row.id))redirects.set(row.id,"copy-"+redirects.size);
      const lookup=id=>redirects.get(id)||id;
      return {
        selection:plan.activeIds?.map(lookup),
        rows:plan.layers.map(l=>{
          if(l===original.get(l.id))return l.id;
          return {...l,id:lookup(l.id),group:lookup(l.group)};
        })
      };
    };
    for(let step=0;step<18;step++){
      const ids=[...new Set(Array.from({length:1+rand(7)},()=>stack[rand(n)].id))];
      const target=stack[rand(n)];
      const position=["above","below","inside"][rand(3)];
      const copy=!!rand(2);
      const inspect=enabled=>{
        D.layerTree=enabled?index:undefined;
        const movable=PS.movableIds({state:{layers:stack}},ids);
        const linked=PS.withLinked(stack,ids);
        const plan=PS.reorderPlan(stack,ids,target.id,position,copy);
        return {movable,linked,plan:summarize(plan)};
      };
      const a=inspect(false),b=inspect(true);
      const eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
      if(!eq(a.movable,b.movable)||!eq(a.linked,b.linked))
        throw Error(JSON.stringify({trial,step,ids,move:a.movable,other:b.movable,links:a.linked,actual:b.linked}));
      if(copy&&b.plan===null&&a.plan){
        const byId=new Map(a.plan.rows.filter(x=>typeof x==="object").map(l=>[l.id,l]));
        let cycle=false;
        for(const row of byId.values()){
          const seen=new Set();
          for(let here=row;here;here=byId.get(here.group)){
            if(seen.has(here.id)){cycle=true;break;}
            seen.add(here.id);
          }
        }
        if(!cycle)throw Error("Valid duplicate omitted at "+trial+" / "+step);
        total.cycles++;
        continue;
      }
      if(!eq(a.plan,b.plan)){
        const at=a.plan?.rows.findIndex((l,i)=>!eq(b.plan?.rows[i],l));
        throw Error(JSON.stringify({trial,step,at,ids,targetId:target.id,position,copy,
          a:a.plan?.rows[at],b:b.plan?.rows[at]}));
      }
      if(!b.plan)total.forbidden++;
      else{
        total.placements+=b.plan.rows.length;
        total.clipped+=b.plan.rows.filter(l=>l.clipping).length;
        if(copy)total.copies++;
        else total.moves++;
      }
    }
  }
  D.layerTree=native;
  return total;
}
test("Multi-selection, linked moves, drag previews and duplication of folder trees",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const editor=fs.readFileSync(path.resolve(__dirname,"../../../web/photoshop.js"),"utf8");
  fs.writeFileSync(path.join(dir,"photoshop.js"),editor.replace("window.TypeRPhotoshop = {",
    "window.TypeRPhotoshop = { reorderPlan, movableIds, withLinked,"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("the original stack, active layers and clipping survive every placement",async t=>{
    const report=await app.evaluate(plans,!!process.env.TYPER_LARGE_TESTS,90000);
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.plans>=630&&report.cycles>0&&report.copies>100&&report.moves>100&&report.clipped>100);
    assert.equal(report.expanded,report.plans*2);
  });
  await t.test("preview, cancel, drop, undo, redo and duplicate in the active page",async t=>{
    const steps=await app.evaluate(()=>{
      const PS=TypeRPhotoshop,{ops}=PS;
      const doc=ops.newDocument({name:"Folder.psd",width:280,height:340,resolution:72,background:"#ffffff"});
      const folder={kind:"group",id:PS.newId(),name:"Sound",visible:true,opacity:1,open:true,blend:"pass through"};
      const layer=(name,options)=>PS.newRaster(name,{...options,bitmap:PS.newCanvas(12,13)});
      const a=layer("Source",{group:folder.id}),b=layer("Clip",{group:folder.id,clipping:true});
      const c=layer("Overlay",{group:null});
      ops.setLayers([doc.state.layers[0],a,b,folder,c],"Arrange",{activeIds:[folder.id]});
      const initial=doc.state.layers;
      ops.previewOrder([folder.id],c.id,"above");
      const preview=doc.orderPreview;
      if(doc.state.layers!==initial||preview.at(-1).id!==folder.id)throw Error("preview");
      ops.previewOrder(null);
      if(doc.orderPreview)throw Error("cancel");
      ops.reorderLayers([folder.id],c.id,"above");
      const change=doc.state.layers;
      if(change.map(l=>l.id).join()!==preview.map(l=>l.id).join())throw Error("drop");
      ops.undo();if(doc.state.layers!==initial)throw Error("undo");
      ops.redo();if(doc.state.layers!==change)throw Error("redo");
      ops.reorderLayers([folder.id],a.id,"inside",true);
      if(doc.state.layers!==change)throw Error("cycle");
      ops.reorderLayers([folder.id],folder.id,"above",true);
      const copy=doc.state.layers.slice(-3),selection=doc.state.activeIds.slice();
      if(copy[2].id===folder.id||selection.join()!==String(copy[2].id))throw Error("selection");
      if(!copy[1].clipping||copy[1].group!==copy[2].id||copy[0].group!==copy[2].id)throw Error("link");
      return copy.map(l=>l.name);
    });
    assert.deepEqual(steps,["Source","Clip","Sound copy"]);
  });
  assert.deepEqual(app.problems,[]);
});
