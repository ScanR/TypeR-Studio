"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const {launch,workspace}=require("./driver.cjs");
test("Smart Paste on dark speech balloons",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  await t.test("polygon boundaries, cropped areas, confidence threshold and sampled mask rows",async()=>{
    const result=await app.evaluate(require("./contrast.cjs"),{check:true},40000);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.checked,128);
    assert.equal(result.masks,35);
    assert.equal(result.dark,30);
  });
  for(const [color,expected]of [["#090e11",255],["#ffffff",0],["#666666",255],["#777777",0]]){
    await t.test("edit, undo and redo with "+color,async()=>{
      const output=await app.evaluate(async background=>{
        const {ops,host}=TypeRPhotoshop;
        const doc=ops.newDocument({name:"Contraste",width:800,height:640,resolution:72,background});
        const example=ops.newText(200,350,"Sortie");
        const params=example.params;
        const make=(r,stroke,polygon)=>{
          const copy=structuredClone(params);
          copy.layerText.textStyleRange[0].textStyle.color={red:r,green:r,blue:r};
          return {plan:polygon?{cleanPolygon:[[20,10],[553,17],[590,400],[6,205]]}:
            {selectionBounds:{left:10,top:15,right:450,bottom:400}},layerName:"Sortie",pointText:true,text:{params:copy,stroke,target:{x:240,y:160}}};
        };
        const items=[make(0,null,false),make(0,null,true),make(0,{enabled:true,size:2,color:{r:255,g:255,b:255}},true),make(222,null,false)];
        const reply=JSON.parse(await host.smartPasteCommit({documentId:doc.id,sessions:items}));
        const colors=()=>reply.layerIds.map(id=>doc.state.layers.find(l=>l.id===id)?.params.layerText.textStyleRange[0].textStyle.color.red??-1);
        const first=colors();ops.undo();const undo=colors();ops.redo();
        return [first,undo,colors()];
      },color);
      const colors=[expected,expected,0,222];
      assert.deepEqual(output,[colors,[-1,-1,-1,-1],colors]);
    });
  }
  assert.deepEqual(app.problems,[]);
});
