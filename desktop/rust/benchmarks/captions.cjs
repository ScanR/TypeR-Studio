"use strict";
// Stress cache eviction in a single document without timing font startup,
// the creation of the layers or the checksums of the resulting frames.
module.exports=async function captions(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const width=1800,height=2400;
  const fontPostScriptName="WildjessNormal";
  await TypeRFonts.ready([fontPostScriptName]);
  await document.fonts.ready;
  const font=TypeRFonts.get(fontPostScriptName);
  if(!font)throw Error("Missing built-in lettering face");
  const doc=ops.newDocument({name:"Captions",width,height,resolution:300,background:"#ffffff"});
  const seed=ops.newText(200,460,"Début !");
  ops.setTextStyle([seed.id],{size:34,fontName:font.family,fontPostScriptName,fontStyleName:font.style});
  const template=doc.state.layers.find(l=>l.id===seed.id);
  const layers=Array.from({length:144},(_,i)=>{
    const l=structuredClone(template),lt=l.params.layerText;
    l.id=PS.newId();l.name="Bulle "+(i+1);
    lt.textClickPoint={horizontal:15+i*19%62,vertical:3+i*11%90};
    lt.textKey="Une autre page "+(i+1)+" !\rSuite...";
    for(const k of ["textStyleRange","paragraphStyleRange"])lt[k]=[{...lt[k][0],from:0,to:lt.textKey.length+1}];
    if(i%3===0)lt.textStyleRange[0].textStyle.color={red:197,green:25,blue:111};
    return l;
  });
  const active=layers.at(-1).id;
  ops.setLayers([doc.state.layers[0],...layers],"Prepare",{activeIds:[active]});
  const content=()=>doc.state.layers.at(-1).params.layerText.textKey;
  const original=content();
  const ctx=PS.newCanvas(width,height).getContext("2d",{willReadFrequently:true});
  const result={},frames=[];
  function render(key){
    const t=performance.now();
    PS.paintDoc(doc,ctx);
    frames.push(ctx.getImageData(0,0,width,height).data);
    result[key]=performance.now()-t;
  }
  render("firstMs");
  render("repeatMs");
  ops.setText(active,"La dernière bulle...\rÀ suivre ?",false);
  if(content()===original)throw Error("Caption edit did not apply");
  render("editMs");
  ops.undo();
  if(content()!==original)throw Error("Caption undo did not apply");
  render("undoMs");
  const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),n=>n.toString(16).padStart(2,"0")).join("");
  const [first,again,edited,undone]=await Promise.all(frames.map(hash));
  if(!first||first!==again||edited===first||undone!==first)throw Error("Caption repaint, edit or undo changed the wrong pixels");
  return {...result,hash:first,edited};
};
