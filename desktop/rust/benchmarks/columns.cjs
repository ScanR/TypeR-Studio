"use strict";
// Start with activated fonts and a real page in memory. Change the size
// of every dialogue at once, then force both layout and final coverage.
// Alternate native CJK faces and a comic face missing the kana.
module.exports=async function columns(platform){
  const PS=TypeRPhotoshop,{ops}=PS;
  const samples=["「海と雪」","斬る","待って……","Sakuは12歳。","世界!?","月…!?…」「","今、ここに。","横浜の空","（誰）","ＡＢＥ","あさ 42！","見… …事。"];
  // Both apps receive the same explicit PostScript names, including the
  // Japanese and Simplified Chinese faces in the same Linux font collection.
  const presets=platform==="linux"
    ? [["Noto Sans CJK JP","NotoSansCJKjp-Regular","Regular"],["Wildjess","WildjessNormal","Normal"],
       ["Noto Sans CJK SC","NotoSansCJKsc-Regular","Regular"],["Noto Serif CJK JP","NotoSerifCJKjp-Regular","Regular"]]
    : [["Hiragino Sans","HiraginoSans-W3","W3"],["Wildjess","WildjessNormal","Normal"],
       ["PingFang SC","PingFangSC-Regular","Regular"],["Hiragino Mincho ProN","HiraMinProN-W3","W3"]];
  const doc=ops.newDocument({name:"縦書き",width:1600,height:2100,resolution:72,background:"#ffffff"});
  const at=performance.now();
  await TypeRFonts.ready(presets.map(s=>s[1]));
  await Promise.all(presets.map(async ([name,ps])=>{
    const f=TypeRFonts.get(ps);
    if(!f?.ready)throw Error("Missing "+name);
    for(let i=0;i<60&&!TypeRFonts.verticalOf(f);i++)await new Promise(requestAnimationFrame);
  }));
  await document.fonts.ready;
  const fontsMs=performance.now()-at;
  const base=ops.newText(200,100,"A");
  const texts=Array.from({length:48},(_,i)=>{
    const l=structuredClone(base);
    const [fontName,fontPostScriptName,fontStyleName]=presets[(i+Math.floor(i/12))%4];
    const lt=l.params.layerText;
    l.id=PS.newId();l.name="T"+i;
    lt.textKey=samples[i%12];
    lt.textStyleRange[0].to=lt.textKey.length+1;
    lt.paragraphStyleRange[0].to=lt.textKey.length+1;
    lt.paragraphStyleRange[0].paragraphStyle.alignment="left";
    lt.textClickPoint={horizontal:94-i%8*12,vertical:2+Math.floor(i/8)*16};
    lt.textShape=[{textType:"point",orientation:"vertical"}];
    Object.assign(lt.textStyleRange[0].textStyle,{size:25,impliedFontSize:25,fontPostScriptName,fontName,fontStyleName,
      textLanguage:"japaneseLanguage",baselineDirection:"normal"});
    return l;
  });
  const canvas=PS.newCanvas(doc.width,doc.height),ctx=canvas.getContext("2d",{willReadFrequently:true});
  const ids=texts.map(l=>l.id);
  ops.setLayers([doc.state.layers[0],...texts],"Add",{activeIds:ids});
  ops.setTextStroke(ids.filter((_,i)=>!(i%3)),{enabled:true,position:"outer",size:2,opacity:100,color:{r:170,g:170,b:170}});
  PS.paintDoc(doc,ctx);
  const started=performance.now();
  ops.setTextStyle(ids,{size:31});
  const updated=performance.now();
  let length=0,glyphs=0;
  for(const l of doc.state.layers){
    if(l.kind!=="text")continue;
    const m=PS.layoutLayer(l,doc).relative.lines[0].m;
    length+=m.advance;
    glyphs+=m.placed.length;
  }
  const fitted=performance.now();
  PS.paintDoc(doc,ctx);
  const end=performance.now();
  const data=ctx.getImageData(0,0,doc.width,doc.height).data;
  let coverage=0;
  for(let i=0;i<data.length;i+=4)coverage+=255-data[i];
  if(coverage<100000||glyphs<100)throw Error("Missing text");
  return {ms:end-started,fontsMs,updateMs:updated-started,layoutMs:fitted-updated,renderMs:end-fitted,coverage,length,glyphs};
};
