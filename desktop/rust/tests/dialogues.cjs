"use strict";
const jobs=[
 ["TypeR : qui est là ?\rTu le sais déjà…","WildjessNormal",28,{}],
 ["Un tout petit peu…\rŒUVRES & PAPIER","Bangers-Regular",21,{tracking:35,syntheticBold:true}],
 ["Ça va aller !\rBientôt, tu verras.","WildjessItalic",26,{syntheticBold:true}],
 ["KRRRAAAKK…\rAchtung !","WildjessBoldItalic",34,{tracking:-25}],
 ["Le cœur en été.\rWalking on air!","ArialMT",28,{fontCaps:"smallCaps"}],
 ["La bête est ici !\rMAJUSCULES","TimesNewRomanPSMT",31,{syntheticItalic:true}],
 ["Bienvenue !\rPlus vite ou…","CDXAmraam-Italic",27,{horizontalScale:118,verticalScale:87}],
 ["Le « défi » final !\rOui, vraiment…","AvenirNext-Regular",25,{ligature:false,tracking:45}],
 ["Maintenant !\rOu jamais...","WildjessNormal",34,{},["Bangers-Regular","WildjessItalic"]],
 ["Dans le silence.\rTu entends ?","ArialMT",27,{},["WildjessNormal","TimesNewRomanPSMT"]],
 ["Ici ! Les autres…\rMIETTES !","Bangers-Regular",29,{syntheticBold:true},["CDXAmraam-Italic","ArialMT"]],
 ["Enfin la sortie !\rTu crois ?","WildjessNormal",29,{},["WildjessItalic","WildjessBoldItalic"]],
 ["待って…！！\r第十六話　光","HiraginoSans-W3",29,{textLanguage:"japaneseLanguage"}],
 ["「ここですか？」\r今日の月です","WildjessNormal",27,{textLanguage:"japaneseLanguage"}],
 ["明天晚上見。\r天氣真不錯！","PingFangTC-Regular",26,{textLanguage:"traditionalChineseLanguage"}],
 ["출발할까요?\r진짜요!","AppleSDGothicNeo-Regular",25,{textLanguage:"koreanLanguage"}],
 ["نلتقي مرة أخرى!\rأين نحن؟","GeezaPro",32,{textLanguage:"arabicLanguage"}],
 ["שלום עולם!\rלהתראות מחר","ArialHebrew",32,{textLanguage:"hebrewLanguage"}],
 ["นี่ไง หนังสือ!\rไปกันเถอะ","Thonburi",28,{textLanguage:"thaiLanguage"}],
 ["Πάμε τώρα!\rПривет, мир!","ArialMT",27,{textLanguage:"russianLanguage"}],
 ["Đây là đâu?\rTôi không biết…","ArialMT",25,{textLanguage:"vietnameseLanguage"}],
 ["“Je t’ai dit…”\rUNE FOIS !","WildjessNormal",28,{syntheticItalic:true,syntheticBold:true}],
 ["Ici, bien sûr.\rUn nouveau défi…","WildjessNormal",27,{tracking:40,fontCaps:"smallCaps"}],
 ["Le signe SECRET !\rILLUSTRATION","Helvetica",23,{fontCaps:"allCaps"}]
];
async function write({jobs,outlined=false}){
 const F=TypeRFonts,PS=TypeRPhotoshop,{ops}=PS;
 const names=[...new Set(jobs.flatMap(([,name,,,alt])=>[name,...(alt||[])]))];
 await F.ready(names);
 const draw=TypeRDesktop.drawGlyphs;
 const columns=2,w=780,h=Math.ceil(jobs.length/columns)*132;
 const doc=ops.newDocument({name:"Dialogues.psd",width:w,height:h,resolution:72,background:"#ffffff"});
 const pack=raw=>{
   let text="";for(let i=0;i<raw.length;i+=32768)text+=String.fromCharCode(...raw.subarray(i,i+32768));
   return btoa(text);
 };
 const attempted=[],drawn=[];
 let id;
 try{
   const base=ops.newText(170,70,"A");
   if(outlined)ops.setTextStroke([base.id],{enabled:true,position:"outer",size:2,opacity:100,color:{r:165,g:171,b:191}});
   const source=doc.state.layers.find(l=>l.id===base.id);
   const getStyle=(face,size,options,colour=0)=>{
     const f=F.get(face);
     return {...source.params.layerText.textStyleRange[0].textStyle,
       fontPostScriptName:face,fontStyleName:f.style,fontName:f.family,
       color:[{red:0,green:0,blue:0},{red:195,green:28,blue:36},{red:42,green:30,blue:176}][colour],
       size,impliedFontSize:size,autoLeading:false,impliedLeading:1.32*size,leading:1.32*size,...options};
   };
   const layers=jobs.flatMap(([text,name,size,style,alt],i)=>{
     if(!F.get(name)||alt?.some(v=>!F.get(v)))return [];
     const l=structuredClone(source);
     l.id=PS.newId();l.name="Letter "+(100+i);
     const lt=l.params.layerText;
     lt.textKey=text;
     lt.textClickPoint={horizontal:i%2?75:25,vertical:(Math.floor(i/2)*132+58)*100/h};
     lt.paragraphStyleRange[0].to=text.length+1;
     const a=alt?text.indexOf(" "):text.length+1;
     const b=text.indexOf("\r")+1;
     lt.textStyleRange=[{from:0,to:a,textStyle:getStyle(name,size,style)}];
     if(alt)lt.textStyleRange.push({from:a,to:b,textStyle:getStyle(alt[0],size,style,1)},{from:b,to:text.length+1,textStyle:getStyle(alt[1],size,style,2)});
     return [l];
   });
   await F.ready(names,layers);
   await document.fonts.ready;
   if(draw)TypeRDesktop.drawGlyphs=(...args)=>{
     const used=draw(...args);
     if(id){attempted.push(id);if(used)drawn.push(id);}
     return used;
   };
   const info=layers.map(l=>{
     id=l.name;
     const vis=PS.visualOf(l,doc),layout=PS.layoutLayer(l,doc);
     return [id,l.params.layerText.textKey,l.params.layerText.textStyleRange.map(r=>r.textStyle.fontPostScriptName),
       layout.anchor,layout.relative.lines.map(line=>line.m.advance),[vis.x,vis.y,vis.canvas.width,vis.canvas.height]];
   });
   id=null;
   ops.setLayers([doc.state.layers[0],...layers],"Prepare",{activeIds:[layers[0].id]});
   const full=TypeRApp.flattened(doc,null);
   const png=TypeRDesktop.encodeImage?await TypeRDesktop.encodeImage(full,"image/png",1):await new Promise(r=>full.toBlob(r));
   const psd=await TypeRPSD.write(doc,"Dialogues.psd");
   return {w,h,drawn,attempted,info,png:pack(new Uint8Array(await png.arrayBuffer())),psd:pack(new Uint8Array(psd))};
 }finally{if(draw)TypeRDesktop.drawGlyphs=draw;ops.closeDoc(doc);}
}
async function inspect(data){
 const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
 const file=new File([bytes],"Dialogues.psd");
 const doc=await TypeRPSD.read(bytes.buffer,file.name,file);
 return doc.layers.filter(l=>l.kind==="text").map(l=>{
   const lt=l.params.layerText,m=TypeRPhotoshop.layoutLayer(l,doc);
   return [l.name,lt.textKey,lt.textStyleRange.map(r=>r.textStyle.fontPostScriptName),m.anchor,m.relative.lines.map(l=>l.m.advance),!!l.raster];
 }).sort((a,b)=>a[0].localeCompare(b[0]));
}
module.exports={jobs,write,inspect};
async function edit(data){
  const PS=TypeRPhotoshop,{ops}=PS;
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  const file=new File([bytes],"Dialogues.psd");
  const doc=await ops.openBlob(file,file.name);
  try{
    const before=doc.state.layers.filter(l=>l.kind==="text");
    const result=[];
    for(const layer of before){
      const read=()=>doc.state.layers.find(l=>l.id===layer.id);
      const content=()=>read().params.layerText.textKey;
      const snapshot=content();
      const names=()=>read().params.layerText.textStyleRange.map(r=>r.textStyle.fontPostScriptName);
      const fonts=names();
      ops.setText(layer.id,snapshot+"!");
      const live=read();
      const visual=PS.visualOf(live,doc);
      const painted=!!visual&&visual.canvas.width>4&&visual.canvas.height>4;
      if(content()!==snapshot+"!"||live.raster||!painted)throw Error("Edit "+layer.name);
      ops.undo();
      if(content()!==snapshot||JSON.stringify(names())!==JSON.stringify(fonts))throw Error("Undo "+layer.name);
      ops.redo();
      if(content()!==snapshot+"!")throw Error("Redo "+layer.name);
      result.push([read().name,content(),fonts]);
    }
    const after=await TypeRPSD.write(doc,"Edited.psd");
    const saved=await TypeRPSD.read(after,"Edited.psd",new File([after],"Edited.psd"));
    for(const [name,text]of result){
      if(saved.layers.find(l=>l.name===name)?.params?.layerText?.textKey!==text)throw Error("Saved "+name);
    }
    return result;
  }finally{ops.closeDoc(doc);}
}
module.exports.edit=edit;
