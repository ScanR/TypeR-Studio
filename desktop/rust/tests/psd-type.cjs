"use strict";
// Compare the document engine text resource itself. Exported pixels alone
// cannot detect the loss of language, alternate forms or a shared path.
async function exercise({seed=321,count=96,size=0,cases=0,mode="compare",repetitions=1}){
  let random=seed;
  const rand=range=>((random=Math.imul(random,1664525)+1013904223>>>0)%range);
  const choice=a=>a[rand(a.length)];
  const ps=TypeRPhotoshop,desktop=window.TypeRDesktop;
  const source=await (await fetch("psd.js")).text();
  const part=(from,to)=>{
    const start=source.indexOf(from),end=source.indexOf(to,start+1);
    if(start===-1||end<0)throw Error(from);
    return source.slice(start,end);
  };
  const expose=part("const blockTree = ","const KERNING_IN = ")+
    part("const blockReal = ","const strokeToPsd = ")+
    'const template=()=>base64Of(blockBytes(blockFromSource(BLOCK_FRESH)));'+
    'return {read:textBlockOf,write:textBlockOut,template,tree:blockOf,bytes:b=>base64Of(blockBytes(b)),list:listAt};';
  const web=Function("PS","blockHas",expose)(()=>ps,(a,b)=>a===b||a===b+"\r");
  const languages=["japaneseLanguage","chineseLanguage","koreanLanguage","standardFrenchLanguage","swissGermanLanguage","standardGermanLanguage","dutchLanguage","croatianLanguage","englishLanguage"];
  const fonts=["WildjessNormal","ArialMT","WildjessItalic","Roboto-Black","マイ書体A","括(弧)","Saku\\Serif","Te⤁st"];
  const names=["Le voilà !","本当だ？","Une voix dans la nuit…","Oui, j'arrive!\rAttends-moi.","a\\b (x) ©é","⠁⤃\u5c08👥\r\r","نلتقي مرة أخرى!","היכן האור?","शुभ रात्रि","ßℤ","", "あ\rい\r","A)B(C\\D","กุ้ง"];
  const style=()=>{
    const s={
      font:{name:choice(fonts)},fontSize:(rand(5200)+1)/48,
      fillColor:{r:rand(256),g:rand(256),b:rand(256)},
      fauxBold:!!rand(2),fauxItalic:!!rand(2),autoLeading:!!rand(2),
      horizontalScale:(150+rand(900))/512,verticalScale:(480+rand(800))/512,
      tracking:rand(600)-320,baselineShift:(rand(2048)-1024)/64,
      fontCaps:rand(3),fontBaseline:rand(3),strikethrough:!!rand(2),
      underline:!!rand(2),ligatures:!!rand(2),dLigatures:!!rand(2),
      language:rand(36),autoKerning:!!rand(2),kerning:rand(4)?0:rand(512)-256
    };
    if(rand(4))s.leading=rand(1234)/17;
    if(rand(3))s.baselineDirection=rand(3);
    if(rand(3))Object.assign(s,{strokeColor:s.fillColor,outlineWidth:rand(444)/7,strokeFlag:true,fillFirst:true});
    return s;
  };
  const node=(i,example)=>{
    const vertical=i%4===0,dialogue=names[i%names.length];
    const value=size?("Part "+i+" • "+choice(names)+" "+names[3]+" 神様、ありがとう！ ").repeat(Math.max(1,Math.floor(size/26))).slice(0,size):dialogue;
    const letter=()=>({autoKern:choice(["manual","metrics","opticalKern"]),contextualLigatures:!!rand(2),textLanguage:choice(languages)});
    const p={justification:choice(["left","right","center","justify-left","justify-right","justify-center","justify-all"]),
      startIndent:rand(200)/7,firstLineIndent:-rand(100)/3,endIndent:rand(80)/5,
      autoLeading:1+rand(512)/1024,autoHyphenate:!!rand(2),hanging:!!rand(2),
      hyphenatedWordSize:8,preHyphen:3,postHyphen:4,consecutiveHyphens:2,zone:18.75,leadingType:0};
    const text={text:value.replace(/\r/g,"\n"),style:style(),paragraphStyle:p,
      shapeType:i%2?"box":"point",antiAlias:["none","smooth","strong","crisp","sharp"][i%5],
      transform:[1,0,0,1,112.5,75.2]};
    if(text.shapeType==="box")text.boxBounds=[-24.75,0,235.25,rand(5300)/39];
    if(vertical)text.orientation="vertical";
    const textStyleRange=[];
    const lt={textKey:value,textStyleRange,orientation:vertical?"vertical":"horizontal",
      paragraphStyleRange:[{from:0,to:value.length,paragraphStyle:{directionType:choice(["dirLeftToRight","dirRightToLeft","auto"])}}]};
    if(i%3&&value.length>1){
      text.styleRuns=[];
      let at=0;
      while(at<value.length){
        const length=Math.min(value.length-at,size?Math.ceil(size/4):1+rand(5));
        const s=i%5?style():{baselineShift:2,kerning:40,autoKerning:false};
        text.styleRuns.push({length,style:s});
        textStyleRange.push({from:at,to:at+length,textStyle:letter()});
        at+=length;
      }
    }else textStyleRange.push({from:0,to:value.length,textStyle:letter()});
    if(example){
      if(i%13===1)text.unknownLayer=12;
      if(i%13===2)text.style.unknownSetting=false;
      if(i%13===3)text.paragraphStyle.unknownParagraph=true;
      if(i%13===4)text.antiAlias="unsupported";
      if(i%13===5){text.style.strokeColor={r:23,g:23,b:23,a:1};delete text.styleRuns;}
      if(i%13===6)text.style.font={name:""};
      if(i%13===7&&text.styleRuns)textStyleRange.reverse();
      if(i%13===8&&text.styleRuns)textStyleRange.push({from:0,to:value.length,textStyle:letter()});
    }
    return [{text},{params:{layerText:lt}}];
  };
  const make=(count,example)=>Array.from({length:count},(_,i)=>node(i,example));
  const clone=a=>structuredClone(a);
  const body=(pairs,old,untouched=[])=>{
    const written=new Map(pairs);
    const children=[...untouched,{children:[...written.keys()].reverse()}];
    return {root:old?{children,engineData:old}:{children},written};
  };
  function summary(input,valid){
    const kids=input.root.children.flatMap(n=>n.children||[n]);
    return [valid,kids.map(n=>n.text.index??null),input.root.engineData];
  }
  const different=(a,b)=>{
    if(a===b)return null;
    const p=a?atob(a):"",q=b?atob(b):"";
    let at=0;
    while(at<p.length&&at<q.length&&p[at]===q[at])at++;
    const where=Math.max(0,at-45);
    return {pos:at,lengths:[p.length,q.length],web:p.slice(where,at+80),rust:q.slice(where,at+80)};
  };
  const compare=async (input,what)=>{
    const a=clone(input),b=clone(input);
    const [valid,indices,block]=summary(a,web.write(a.root,a.written));
    const [done,actual,updated]=summary(b,await desktop.writePsdType(b.root,b.written,web.template));
    if(valid!==done||JSON.stringify(actual)!==JSON.stringify(indices)){
      throw Error(what+" model indices "+JSON.stringify([valid,done,indices,actual]).slice(0,750));
    }
    const error=different(block,updated);
    if(error)throw Error(what+" "+JSON.stringify(error));
    if(block){
      const webModels=web.read(a.root),rustModels=await desktop.readPsdType(updated);
      const order=v=>v===null||typeof v!=="object"?v:Array.isArray(v)?v.map(order):
        Object.fromEntries(Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>[k,order(v[k])]));
      if(!rustModels)throw Error(what+" native reader unavailable");
      if(webModels.length!==rustModels.length)throw Error(what+" model count");
      for(const [i,m]of webModels.entries()){
        const x=JSON.stringify(order(m)),y=JSON.stringify(order(rustModels[i]));
        if(x!==y)throw Error(what+" model "+i+" "+x.slice(0,360)+" vs "+y.slice(0,360));
      }
    }
    return {indices,block};
  };
  const input=make(count,false);
  if(mode==="benchmark"){
    const native=!!desktop?.writePsdType;
    const times=[],reads=[];
    const copy=body(input,null);
    let valid,layers;
    const measure=async()=>{
      const batch=clone(copy),start=performance.now();
      valid=native?await desktop.writePsdType(batch.root,batch.written,web.template):web.write(batch.root,batch.written);
      const split=performance.now();
      layers=native?await desktop.readPsdType(batch.root.engineData):web.read(batch.root);
      const end=performance.now();
      if(!valid||layers?.length!==count)throw Error("Text model mismatch "+layers?.length);
      times.push(split-start);reads.push(end-split);
      return batch.root.engineData;
    };
    let block;
    for(let i=0;i<repetitions;i++)block=await measure();
    const raw=Uint8Array.from(atob(block),c=>c.charCodeAt(0));
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",raw)),v=>v.toString(16).padStart(2,"0")).join("");
    return {count,bytes:raw.length,chars:layers.reduce((v,r)=>v+r.text.length,0),hash,
      writeMs:times.reduce((a,b)=>a+b)/repetitions,readMs:reads.reduce((a,b)=>a+b)/repetitions};
  }
  const first=await compare(body(input),"fresh");
  const old=first.block;
  const preserve=clone(input.slice(0,Math.floor(count/2)).map((pair,i)=>({...pair[0],text:{...pair[0].text,index:i}})));
  const changed=make(count,false);
  changed.forEach(([,layer],i)=>{layer.raw={text:{index:i}};});
  const result=await compare(body(changed,old,clone(preserve)),"retained");
  await compare(body(make(count,true),old),"unknown fields");
  await compare(body([],old,clone(preserve)),"unedited");
  await compare(body([],null,clone(preserve)),"empty");
  for(let turn=0;turn<cases;turn++){
    const n=1+rand(17),pairs=make(n,turn%2);
    pairs.forEach(([,layer])=>{layer.raw={text:{index:rand(count)}};});
    const tree=web.tree({engineData:old});
    const models=web.list(tree,1,1);
    const styles=web.list(tree,0,1,0);
    styles[0].d.push(["7",{r:".025"}]);
    if(turn%2&&models.length>1)web.list(models[1],1,0)[0]=web.list(models[0],1,0)[0];
    const retained=clone(preserve);
    if(retained.length>0&&turn%3===0)retained[0].text.text="different";
    if(turn%4===0)retained.push({text:{text:"Hello!",index:count+3}});
    await compare(body(pairs,web.bytes(tree),retained),"mixed "+turn);
  }
  return {count,cases,bytes:[atob(old).length,atob(result.block).length],indices:result.indices};
}
module.exports={exercise};
