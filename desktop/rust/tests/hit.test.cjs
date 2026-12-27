"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Find the top layer in the current document and keep exact pixel and shape tests",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const setup=await app.evaluate(()=>{
    const PS=TypeRPhotoshop,{ops,newId}=PS;
    const doc=ops.newDocument({name:"Hits.psd",width:800,height:1050,resolution:72,background:"#ffffff"});
    const sample=ops.newText(170,170,"Page");
    function letter(i){
      const layer=structuredClone(sample);
      layer.id=newId();
      const p=layer.params.layerText;
      p.textClickPoint={horizontal:12*(i%8)+7,vertical:2+Math.floor(i/8)*7.5};
      p.textKey=layer.name="L"+i;
      if(i%11===1)layer.visible=false;
      if(i%13===1)layer.locked=true;
      if(i%25===9)layer.clipping=true;
      if(i%17===2){
        layer.rotated=true;
        const c=Math.cos(.43),s=Math.sin(.43);
        layer.spin=[c,s,-s,c];
      }
      return layer;
    }
    const letters=Array.from({length:104},(_,i)=>letter(i));
    const a=letters[23].id,b=letters[71].id;
    const bitmap=PS.newCanvas(800,1050),ctx=bitmap.getContext("2d",{willReadFrequently:true});
    ctx.fillRect(10,20,20,500);ctx.fillRect(250,486,44,55);
    const pixel={id:newId(),name:"Overlay",kind:"raster",bitmap,visible:true,opacity:1,blend:"normal",dx:0,dy:0};
    const stack=[doc.state.layers[0],...letters,pixel];
    ops.setLayers(stack,"Build",{activeIds:[a]});
    const api=TypeRDesktop,fast=api.hitStack;
    const points=[];
    for(let i=0;i<925;i++)points.push([i*17.27%856-25,i*331.13%1100-24,i%3===0]);
    points.push([17,45],[20,110],[252,499],[0,0],[5000,3500],[-100,-500]);
    const compare=(label,current=doc)=>{
      const coords=points.slice();
      for(const l of current.state.layers)if(l.kind==="text"){
        const {left,right,top,bottom}=PS.frameOf(l,current);
        coords.push([left-6,top-6],[right+6,bottom+6],[left-6.0001,top],[right+6.00001,bottom]);
      }
      const hit=c=>ops.hitLayer(...[c[0],c[1],c[2],current])?.id??null;
      api.hitStack=null;const expected=coords.map(hit);
      let used=0;
      api.hitStack=(...args)=>{
        const find=fast(...args);
        return find&&((...args)=>{used++;return find(...args);});
      };
      try{
        const results=coords.map(hit);
        const first=results.findIndex((v,i)=>v!==expected[i]);
        if(first>=0)throw Error(label+" at "+coords[first]+": got "+results[first]+", expected "+expected[first]);
        if(used<coords.length-1)throw Error("Missing Rust hit tests for "+label+": "+used);
        return [expected.filter(v=>v!==null).length,used];
      }finally{api.hitStack=fast;}
    };
    window.hitFixture={doc,ops,a,b,stack,letters,bitmap,pixel,compare};
    return compare("initial");
  });
  assert.ok(setup[0]>100&&setup[1]>1300);
  for(const [name,change]of Object.entries({
    "locked and hidden":"ops.setLayerProps(a,{visible:false},'Hidden');ops.setLayerProps(b,{locked:true},'Locked');",
    "live pixels with the same stack":"const c=bitmap.getContext('2d');c.clearRect(0,0,800,1050);c.fillRect(200,20,200,200);",
    "style and height":"ops.setTextStyle([letters[0].id],{size:54,impliedFontSize:54});",
    "vertical text":"ops.setTextOrientation([letters[4].id],'vertical');",
    "move and change the name":"ops.moveLayers([letters[5].id],97,25);ops.setText(letters[5].id,'An extended text');",
    "order":"ops.setLayers([doc.state.layers[0],...doc.state.layers.slice(1).reverse()],'Order');",
    "group":"ops.selectLayer(letters[0].id);ops.selectLayer(letters[1].id,true);ops.groupLayers('Both');",
    "hidden group":"ops.toggleLayer(doc.state.layers.find(l=>l.kind==='group').id);",
    "undo":"ops.undo();ops.undo();ops.undo();",
    "redo":"ops.redo();ops.redo();ops.redo();",
    "another page size and resolution":"compare('copy',{...doc,width:1200,height:950,resolution:144});",
    "after closing a different document":"const other=ops.newDocument({name:'second',width:100,height:250,resolution:72,background:'#fff'});ops.closeDoc(other);",
  }))await t.test(name,async()=>{
    const pass=await app.evaluate(([label,change])=>{
      const {doc,ops,a,b,stack,letters,bitmap,pixel,compare}=hitFixture;
      eval(change);
      return compare(label);
    },[name,change]);
    assert.ok(pass[1]>1300);
  });
  assert.deepEqual(app.problems,[]);
});
