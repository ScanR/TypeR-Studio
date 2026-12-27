"use strict";
// Time the editor helpers independent of painting and font measurement.
module.exports=async function frames(){
  const src=await (await fetch("./photoshop.js")).text();
  const part=(name,next)=>{
    const a=src.indexOf("  const "+name+" = "),b=src.indexOf(next,a);
    if(a<0||b<=a)throw Error("Text helper moved: "+name);
    return src.slice(a,b);
  };
  const helper=Function("breaksBare","clone",
    part("UNCUT_TEXT","  const realHyphen =")+
    part("realHyphen","\n  };")+"\n  };\n"+
    part("sameStyle","  // A selected range")+
    part("unwrapText","  // A layer moved")+
    part("rangesOfLines","  // resolution: the page")+
    part("sizeRatio","  // A paragraph text whose")+
    "\nreturn {unwrapText,rangesOfLines,sizeRatio};"
  )(TypeRPhotoshop.breaksBare,s=>JSON.parse(JSON.stringify(s)));
  const input="Rebon-\rdir pour dire à quel\rpoint la lu-\rmière l’étonne. 「先\r輩」\r".repeat(90);
  const source="Rebondir pour dire à quel point la lumière l’étonne. 「先輩」 ".repeat(90);
  const styles=Array.from({length:12},(_,i)=>({fontPostScriptName:"WildjessNormal",size:12.45+i,tracking:i*2,
    color:{red:8+i,green:77,blue:122}}));
  function make(step){
    return {textKey:input,textStyleRange:Array.from({length:Math.ceil(input.length/step)},(_,i)=>({
      from:i*step,to:Math.min(input.length,(i+1)*step),textStyle:styles[i%styles.length]
    })),paragraphStyleRange:[{from:0,to:input.length}]};
  }
  const a=make(15),b=make(19),samples=Array.from({length:20},()=>make(13)),
    lines=Array.from({length:200},(_,i)=>({runs:[{text:"Rebondir",style:styles[i%12]},
      {text:" pour dire à quel point ",style:styles[(i+1)%12]},{text:"la lumière",style:styles[(i+2)%12]}]}));
  let sum=0,ranges;
  const t=performance.now();
  for(let i=0;i<80;i++)sum+=helper.sizeRatio(a,b);
  const t1=performance.now();
  for(const sample of samples)helper.unwrapText(sample,source);
  const t2=performance.now();
  for(let i=0;i<20;i++)ranges=helper.rangesOfLines(lines,styles[0]);
  const t3=performance.now();
  const result=JSON.stringify([sum,samples[19],ranges]);
  let hash=0;
  for(let i=0;i<result.length;i++)hash=Math.imul(hash,33)+result.charCodeAt(i)>>>0;
  if(!samples[0].textKey.startsWith("Rebondir pour dire à quel point la lumière"))throw Error("Reflow failed");
  return {scale:t1-t,unwrap:t2-t1,point:t3-t2,hash:hash.toString(16)};
};
