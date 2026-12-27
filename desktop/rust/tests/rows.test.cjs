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
  assert.deepEqual(app.problems,[]);
});
