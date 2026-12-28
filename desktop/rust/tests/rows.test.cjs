"use strict";
const path=require("node:path"),fs=require("node:fs");
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("The layer list follows each edit and its history",async t=>{
  const work=workspace(),dir=path.join(work.profile,"fixtures");
  fs.mkdirSync(dir,{recursive:true});
  const source=fs.readFileSync(path.resolve(__dirname,"../../../web/app.js"),"utf8");
  fs.writeFileSync(path.join(dir,"app.js"),source.replace("  let layersScrollFrame = 0;",
    "  window.rebuildAllRows=()=>{layerList=null;renderLayers();};\n  let layersScrollFrame = 0;"));
  const app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await app.evaluate(()=>{
    const {ops}=TypeRPhotoshop;
    const doc=ops.newDocument({width:480,height:480,resolution:72,name:"Layer row.psd",background:"#ffffff"});
    TypeRApp.setTool("move");
    const a=ops.newText(120,80,"First text").id,b=ops.newText(120,220,"Second text").id;
    const list=document.getElementById("layers");
    const row=id=>document.getElementById("layer-row-"+id);
    function snapshot(){
      const tree=list.cloneNode(true);
      for(const node of tree.querySelectorAll("[class]"))node.className.baseVal!==undefined
        ?node.setAttribute("class",[...node.classList].sort().join(" "))
        :node.className=[...node.classList].sort().join(" ");
      const shape=[...list.children].map(element=>[element.offsetHeight,element.offsetWidth]);
      return JSON.stringify([tree.innerHTML,shape]);
    }
    function check(step){
      const before=snapshot();rebuildAllRows();const rebuilt=snapshot();
      if(before!==rebuilt){
        let n=0;while(before[n]===rebuilt[n])n++;
        throw Error(step+" at "+n+"\n"+before.slice(n-45,n+68)+"\n"+rebuilt.slice(n-45,n+68));
      }
    }
    window.layerFixture={ops,doc,a,b,list,row,check};
  });
  await t.test("A plain edit retains the row, the name and the eye, including undo and redo",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const {ops,a,b,row,check}=layerFixture;
      const before=row(a),eye=before.querySelector(".layer__eye");
      ops.moveLayers([a],12,5);
      const moved=before===row(a);
      ops.setText(a,"Du texte 日本語");ops.selectLayer(a);
      const text=before.querySelector(".layer__name").textContent;
      const label=eye.getAttribute("aria-label").endsWith("Du texte 日本語");
      eye.click();const hidden=row(a).classList.contains("is-hidden");
      ops.undo();const visible=eye.getAttribute("aria-pressed");
      ops.redo();
      const after=row(a)===before&&row(a).querySelector(".layer__eye")===eye;
      ops.selectLayer(b,true);
      check("multi-select with text");
      return {moved,text,label,hidden,visible,after};
    }),{moved:true,text:"Du texte 日本語",label:true,hidden:true,visible:"true",after:true});
  });
  await t.test("A double-click opens the latest text and dragging uses its current name",async()=>{
    assert.deepEqual(await app.evaluate(()=>{
      const {ops,a,row}=layerFixture;
      ops.selectLayer(a);ops.toggleLayer(a);
      const before=row(a);
      ops.setText(a,"Latest value");
      const d=new DataTransfer();
      before.dispatchEvent(new DragEvent("dragstart",{bubbles:true,dataTransfer:d}));
      before.dispatchEvent(new DragEvent("dragend",{bubbles:true,dataTransfer:d}));
      const dragged=d.getData("text/plain");
      row(a).querySelector(".layer__thumb").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
      const input=document.getElementById("editor");
      const editing=input.value;
      input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
      return {dragged,editing};
    }),{dragged:"Latest value",editing:"Latest value"});
  });
  for (const [label,body] of Object.entries({
    "locked layers and labels":'ops.setLayerProps(a,{locked:true,color:"red"},"Locked");ops.setText(b,"After label");',
    "a replacement changing several layers":'ops.setLayers(doc.state.layers.map(l=>l.id===a?{...l,locked:false}:l.id===b?{...l,name:"New caption",visible:false}:l),"Multi");',
    "collective selection":'ops.selectLayer(a);ops.selectLayer(b,true);',
    "parent and collapsed group":'ops.groupLayers("Text");const group=doc.state.layers.find(l=>l.kind==="group");ops.setLayerProps(group.id,{open:false},"Collapse");ops.setText(a,"Inside");',
    "selecting a hidden child":'ops.selectLayer(a);ops.setText(a,"Visible again");',
    "a live mask":'ops.addMask("revealAll",[a]);ops.setText(a,"With mask");',
    "an effect":'ops.setTextStroke([b],{enabled:true,opacity:100,size:2,color:{r:1,g:2,b:3}});ops.setText(b,"Styled");',
    "missing typeface":'ops.setTextStyle([b],{fontPostScriptName:"TypeRMissingExample"});',
    "clipping":'ops.clipToBelow(b);ops.setText(b,"Another edit");',
    "rewinding and going forward":'for(let i=0;i<16;i++){ops.undo();check("undo "+i);}for(let i=0;i<16;i++){ops.redo();check("redo "+i);}',
  }))await t.test(label,async()=>{
    await app.evaluate(({body,label})=>{
      const {ops,doc,a,b,row,check}=layerFixture;
      eval(body);check(label);
    },{body,label});
  });
  await t.test("Rapid brush edits keep the row and display the latest layer after the next frame",
      {skip:process.platform==="win32"},async t=>{
    const result=await app.evaluate(async()=>{
      const PS=TypeRPhotoshop,{ops}=PS;
      // The page comes first. A thumbnail follows once the frame is out.
      const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>setTimeout(()=>TypeRDesktop.afterPaint(resolve))));
      const doc=ops.newDocument({name:"Ink",width:1700,height:2400,resolution:72,background:"#ffffff"});
      const layer=PS.newRaster("Ink");
      PS.commitEdit(doc,"Layer",{layers:doc.state.layers.concat(layer),activeIds:[layer.id]});
      try{
        const {row,check}=layerFixture;
        const initial=row(layer.id);
        const thumb=()=>row(layer.id).querySelector(".layer__thumb canvas");
        const read=()=>{
          const c=thumb();
          return Array.from(new Uint32Array(c.getContext("2d").getImageData(0,0,c.width,c.height).data.buffer));
        };
        const empty=read();
        const stroke=(x,y,n)=>{
          ops.beginStroke(layer.id,{size:113,hardness:100,color:{red:71,green:99,blue:173}});
          for(let i=0;i<n;i++)ops.extendStroke(x+i*7,y+i*9);
          ops.endStroke();
        };
        for(let i=0;i<80;i++)stroke(86+i*14,270+i*21,11);
        const retained=row(layer.id)===initial;
        await frame();
        const a=read();
        stroke(1380,206,16);
        await frame();
        const b=read();
        const same=(first,second)=>first.every((v,i)=>v===second[i]);
        ops.undo();await frame();
        const undo=read();
        ops.redo();await frame();
        const redo=read();
        const later=row(layer.id)===initial;
        // A structural change can replace the pending row before the next
        // frame. Its callback cannot take a thumbnail from the replacement.
        stroke(148,1857,9);
        const eye=initial.querySelector(".layer__eye");
        eye.click();
        await frame();await frame();
        const visible=row(layer.id).querySelector(".layer__eye").getAttribute("aria-pressed");
        const hidden=doc.state.layers.at(-1).visible;
        const changed=read();
        check("hidden after ink");
        return {retained,later,hidden,visible,
          newPixels:!same(empty,a)&&!same(a,b)&&!same(b,changed),
          undo:same(a,undo),redo:same(b,redo),afterRebuild:same(changed,read())};
      }finally{ops.closeDoc(doc);}
    });
    t.diagnostic(JSON.stringify(result));
    assert.deepEqual(result,{retained:true,later:true,hidden:false,visible:"false",newPixels:true,undo:true,redo:true,afterRebuild:true});
  });
  assert.deepEqual(app.problems,[]);
});
