"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
async function hierarchy(big){
  const PS=TypeRPhotoshop,D=TypeRDesktop;
  await D.layoutReady;
  let seed=873197;
  const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
  const close=(a,b)=>Math.abs(a-b)<1e-12;
  const failed=(caseId,type,details=[])=>{throw Error(JSON.stringify({caseId,type,details}));};
  const same=(caseId,kind,a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))failed(caseId,kind,[a,b]);};
  const status={layers:0,clips:0,groups:0,styled:0,visits:0,slots:0,stale:0};
  const saved=[];
  for(let trial=0;trial<(big?256:55);trial++){
    const count=21+rand(big?270:123);
    const layers=[],folders=[];
    for(let i=0;i<count;i++){
      const folder=i===1||i>1&&rand(5)===0;
      const group=i<2||!folders.length||rand(4)===0?null:folders[rand(folders.length)].id;
      const id=(trial%7===1?"lyr":"")+(i+101);
      const layer={id:trial%7===1?id:Number(id),name:"L"+i,kind:folder?"group":"raster",isBackground:!i,group,
        clipping:!folder&&!!i&&rand(3)===0,visible:rand(11)>0,open:!!rand(5),opacity:rand(4)?rand(100)/100:undefined,
        blend:folder?(rand(4)===0?"multiply":"pass through"):"normal"};
      if(folder)folders.push(layer);
      layers.push(layer);
    }
    for(let i=2;i<count;i++){
      const j=rand(i)+1;
      [layers[i],layers[j]]=[layers[j],layers[i]];
    }
    const graph=D.layerTree;
    D.layerTree=undefined;
    const set=layers.slice(),ref=PS.ops.clipping({state:{layers:set}});
    const sets=folders.map(l=>[...PS.familyOf(set,l.id)]);
    D.layerTree=graph;
    const doc={state:{layers}};
    const byId=PS.layerIndex(doc),tree=D.layerHierarchy(byId),clip=PS.ops.clipping(doc);
    if(!tree||byId!==tree.byId||!tree.anyStyled&&ref.bases.size)failed(trial,"tree");
    same(trial,"clipped",[...clip.clipped],[...ref.clipped]);
    same(trial,"bases",[...clip.bases],[...ref.bases]);
    same(trial,"baseOf",[...clip.baseOf],[...ref.baseOf]);
    status.clips+=clip.clipped.size;
    const isolated=l=>l.kind==="group"&&(l.blend==="multiply"||ref.bases.has(l.id));
    const slots=[],walk=p=>{
      for(const row of layers)if(!row.isBackground&&row.group===p){
        if(row.kind==="group"){slots.push(null);walk(row.id);}
        slots.push(row.id);
      }
    };
    walk(null);
    same(trial,"slots",tree.actionSlots(),slots);
    status.slots+=slots.length;
    const contents=new Map();
    for(let i=0;i<layers.length;i++){
      const l=layers[i],opacity=p=>p.opacity===undefined?1:p.opacity;
      status.layers++;
      let hidden=false,closed=false,above=1,opacityIn=opacity(l),shown=l.visible!==false,outer=null,nearest=null,depth=0;
      for(let id=l.group;id;){
        const p=byId.get(id);
        if(p.visible===false)hidden=true;
        if(!p.open)closed=true;
        above*=opacity(p);
        if(isolated(p)){outer=p;nearest||=p;}
        if(!nearest){
          opacityIn*=opacity(p);
          if(p.visible===false)shown=false;
        }
        id=p.group;depth++;
      }
      if(nearest){
        const list=contents.get(nearest.id)||[];
        list.push(l.id);
        contents.set(nearest.id,list);
      }
      if(tree.depth(i)!==depth||tree.folded(i)!==closed||tree.hidden(i)!==hidden||
          tree.isolated(i)!==isolated(l)||tree.styledParent(l,false)!==nearest||tree.styledParent(l,true)!==outer)
        failed(trial,"ancestors",[l.id]);
      const chain=tree.chain(l),inside=tree.inside(l);
      if(!close(chain.opacity,hidden?0:above)||!close(inside.opacity,opacityIn)||inside.visible!==shown||
         chain.visible!==(l.visible!==false&&!hidden))failed(trial,"opacity",[l.id,chain,inside]);
      if(tree.chain({...l,visible:false}).visible)failed(trial,"temporary visibility");
      if(tree.chain({...l,group:"missing"})!==undefined)failed(trial,"temporary parent");
    }
    for(let i=0;i<folders.length;i++){
      const folder=folders[i];
      status.groups++;
      same(trial,"family",[...PS.familyOf(layers,folder.id)],sets[i]);
      status.visits+=sets[i].length;
      if(isolated(folder)){
        status.styled++;
        same(trial,"contents",tree.contents(folder).map(l=>l.id),contents.get(folder.id)||[]);
      }
    }
    if(trial%4===0)saved.push([tree,folders[0].id,sets[0]]);
  }
  for(const [tree,id,ids] of saved.reverse()){
    same(id,"reactivated family",[...tree.family(id)],ids);
    status.stale++;
  }
  return status;
}
test("Nested folders, clipping chains, action slots and grouped rendering",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("the resolved indices match the document and its original insertion order",async t=>{
    const report=await app.evaluate(hierarchy,!!process.env.TYPER_LARGE_TESTS,90000);
    t.diagnostic(JSON.stringify(report));
    assert.ok(report.layers>3000&&report.clips>100&&report.groups>500&&report.styled>100);
  });
  await t.test("malformed parentage is never promoted to an indexed tree",async()=>{
    const report=await app.evaluate(()=>{
      const index=TypeRDesktop.layerTree;
      const node=(id,group)=>({id,group,kind:"group"});
      return [[node(1,1)],[node(1),node(1)],[node(1,2),node(2,1)],[node(7,"invalid")],
        [node(1),node(3,10),{id:10,kind:"text"}],[node(0)]].map(a=>!!index(a,()=>false));
    });
    assert.deepEqual(report,[false,false,false,false,false,false]);
  });
  await t.test("isolated folders, clipping and hidden descendants flatten to the same pixels",async t=>{
    const report=await app.evaluate(async big=>{
      const PS=TypeRPhotoshop,{ops}=PS,D=TypeRDesktop,create=D.layerTree;
      const width=312,height=260;
      let batches=0,comparisons=0,hidden=0,steps=0;
      const render=(i,native)=>{
        const id=()=>PS.newId(),folders=[];
        const group=(parent,name,options={})=>{
          const g={kind:"group",name,id:id(),group:parent?.id||null,blend:"pass through",opacity:1,visible:true,...options};
          folders.push(g);
          return g;
        };
        const root=group(null,"Outer",{opacity:.73,blend:i%3===0?"multiply":"pass through"});
        const a=group(root,"Isolated",{blend:i%3?"normal":"screen",isolated:true,opacity:.83});
        const b=group(a,"Open",{opacity:.52,visible:i%9!==4,open:i%7>0});
        const c=group(b,"Clipped",{opacity:.55});
        const d=group(c,"Deep",{opacity:.74,blend:i%2?"multiply":"pass through"});
        const e=group(root,"Closed",{open:false,opacity:.69});
        const layers=[];
        const add=(parent,n,options={})=>{
          const canvas=PS.newCanvas(62,90),ctx=canvas.getContext("2d");
          ctx.fillStyle="rgba("+(n*51%255)+","+(n*113%231)+","+(i*7%251)+",.74)";
          ctx.fillRect(0,0,62,90);ctx.clearRect(n%17,n%9,14,39);
          const layer=PS.newRaster("Layer "+n,{bitmap:canvas,group:parent?.id||null,
            dx:14+n*23%210,dy:8+(n*15+i)%140,opacity:.61+(n*7%34)/100,...options});
          if(!layer.visible)hidden++;
          layers.push(layer);
        };
        add(null,8);
        add(root,3);
        add(a,4);add(a,7,{clipping:true});
        add(b,2);
        add(c,5);
        add(d,6);add(d,13,{clipping:i%2===0,visible:i%8!==0});
        layers.push(d,c);
        add(b,10,{clipping:true});add(b,9,{clipping:true});
        layers.push(b);
        add(a,12,{clipping:i%2===0});layers.push(a);
        add(root,16,{clipping:true});
        add(e,15);layers.push(e);
        layers.push(root);
        add(null,5,{clipping:i%5===1});
        add(null,11);
        const hooked=new WeakSet();
        D.layerTree=native?(...args)=>{
          const tree=create(...args);
          if(tree&&!hooked.has(tree)){
            hooked.add(tree);
            const contents=tree.contents;
            tree.contents=l=>{const children=contents(l);if(children)batches++;return children;};
          }
          return tree;
        }:undefined;
        const doc=ops.addDoc({name:"Folders",path:"new://layer-groups-"+id(),width,height,resolution:72,layers});
        try{
          const ctx=PS.newCanvas(width,height).getContext("2d",{willReadFrequently:true});
          const options=i%7===4?{skip:layer=>layer.name==="Layer 10"}:{};
          PS.paintDoc(doc,ctx,options);
          if(i%3===2){
            ops.toggleLayer(a.id);PS.paintDoc(doc,ctx);
            ops.undo();PS.paintDoc(doc,ctx,{rect:{left:21,top:11,right:229,bottom:175}});
          }
          steps++;
          return new Uint32Array(ctx.getImageData(0,0,width,height).data.buffer);
        }finally{ops.closeDoc(doc);D.layerTree=create;}
      };
      for(let i=0;i<(big?36:12);i++){
        const a=render(i,false),b=render(i,true);
        const diff=a.findIndex((v,i)=>v!==b[i]);
        if(diff!==-1)return {diff,i,expected:a[diff],actual:b[diff],batches};
        if(!a.some(v=>v))throw Error("Empty group");
        comparisons+=a.length;
      }
      return {batches,comparisons,hidden,steps};
    },!!process.env.TYPER_LARGE_TESTS,90000);
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.diff,undefined);
    assert.ok(report.batches>20&&report.steps>=24);
  });
  assert.deepEqual(app.problems,[]);
});
