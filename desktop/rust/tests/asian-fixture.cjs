"use strict";
module.exports=function asian(seed,length=360){
  const words=Array.from("画面下一第一雪カぼちゃ百合～ー「日本語…‥」！“世界”‘文’〈汉字〉々ㇷ゚ﾊﾟ・。〈雪〉～a-\t\r\n🙃𠀀𰻞𛀀‐.呃“...ué ・％😀\u0301、（食）『花舞』!?！？，．か\u3099中国ＢＣＤ⋆§¥’©℃");
  const extra=["10","12","!?","!!!","5.3","2026","199,25","of 13","12:04","12%","a12a","99.","1/23/45","31-X","🇯🇵","👨‍👨‍👦","📚","🐛","ำ","ຳ","ရ","န","い\u3099","𠮷\u{e0100}","한글","A.I.","か\u3099","\n\r\n","🫠","été","\u2069"];
  let x=seed+1;
  const rand=limit=>((x=Math.imul(x,1664525)+1013904223>>>0)>>>8)%limit;
  let text="";
  for(let i=0;i<length;i++)text+=rand(5)?words[rand(words.length)]:extra[rand(extra.length)];
  const n=text.length;
  const styles=Array.from({length:11},(_,id)=>({id,size:id+23}));
  const ranges=[];
  switch(seed%7){
    case 0:break;
    case 1:ranges.push({from:0,to:n,textStyle:styles[0]});break;
    case 2:case 3:
      for(let i=0;i<n;i++)ranges.push({from:i,to:i+1,textStyle:styles[rand(styles.length)]});
      break;
    case 4:
      for(let i=0;i<n;i+=10)ranges.unshift({from:i,to:i+13,textStyle:styles[rand(styles.length)]});
      break;
    case 5:
      for(let i=0;i<n;i+=4)ranges.push({from:i,to:i+2,textStyle:styles[rand(styles.length)]});
      break;
    case 6:
      for(let i=0;i<n;i+=17)ranges.push({from:rand(n+21)-10,to:rand(n+12),textStyle:styles[rand(styles.length)]});
      break;
  }
  return {textKey:text,textStyleRange:ranges,textShape:[{orientation:seed%2===1?"vertical":"horizontal"}]};
};
