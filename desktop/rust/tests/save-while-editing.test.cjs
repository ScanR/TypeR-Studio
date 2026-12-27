"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const path=require("node:path"),fs=require("node:fs");
const {launch,workspace}=require("./driver.cjs");
const {prepare}=require("./chapter.cjs");
async function edit({when,coalesce,w}){
  const PS=TypeRPhotoshop,{ops}=PS;
  const name="Corrections-"+w+"-"+when+".psd";
  const handle=await benchDirectory.getFileHandle(name,{create:true});
  const doc=ops.newDocument({name,width:w,height:w,resolution:72,background:"#ffffff"});
  doc.handle=handle;
  const id=ops.newText(120,115,"Initial").id;
  ops.setText(id,"Version A",coalesce);
  const position=doc.historyIndex;
  const first=doc.history[position];
  const write=TypeRPSD.write;
  let changed=0;
  const change=()=>{
    changed++;
    ops.setText(id,"Version B",coalesce);
    ops.setText(id,"Version C",coalesce);
  };
  if(when==="during")TypeRPSD.write=async(...args)=>{
    const bytes=await write(...args);
    change();
    return bytes;
  };
  try{if(!await TypeRApp.save())throw Error("save failed");}
  finally{TypeRPSD.write=write;}
  if(when==="after")change();
  const live=()=>doc.state.layers.find(l=>l.id===id).params.layerText.textKey;
  async function fileText(){
    const lib=await TypeRPSD.library();
    const raw=await (await handle.getFile()).arrayBuffer();
    const root=lib.readPsd(raw,{useRawData:true,skipCompositeImageData:true,skipThumbnail:true});
    return root.children.find(l=>l.text)?.text.text;
  }
  const status={file:await fileText(),view:live(),changed,dirty:PS.isDirty(doc),distance:doc.historyIndex-position,saved:doc.savedId===first.id};
  ops.undo();
  status.undo=live();status.clean=!PS.isDirty(doc);
  ops.redo();
  status.redo=live();status.dirtyAgain=PS.isDirty(doc);
  if(!await TypeRApp.save())throw Error("resave");
  status.written=await fileText();
  status.done=!PS.isDirty(doc);
  ops.closeDoc(doc);
  return status;
}
test("Typing during or immediately after a PSD save always creates a new revision",async t=>{
  const work=workspace(),app=await launch(work);
  t.after(async()=>{try{await app.close();}finally{work.remove();}});
  const folder=path.join(path.dirname(work.profile),"chapter");
  fs.mkdirSync(folder,{recursive:true});
  await prepare(app,"rust",folder);
  for(const w of [360,820])for(const coalesce of ["typing","gesture:input"])for(const when of ["during","after"]){
    await t.test(w+" "+coalesce+" "+when,async t=>{
      const status=await app.evaluate(edit,{w,coalesce,when});
      t.diagnostic(JSON.stringify(status));
      assert.deepEqual(status,{changed:1,file:"Version A",view:"Version C",dirty:true,distance:1,saved:true,
        undo:"Version A",clean:true,redo:"Version C",dirtyAgain:true,written:"Version C",done:true});
    });
  }
  assert.deepEqual(app.problems,[]);
});
