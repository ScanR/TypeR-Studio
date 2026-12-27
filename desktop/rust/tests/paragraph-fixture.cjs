"use strict";
module.exports=function paragraphs(){
  const examples=[
    ["standardFrenchLanguage","Devant l’établissement, quelqu’un s’est arrêté. Jusqu’ici, qu’as-tu remarqué ?"],
    ["englishLanguage","It's a perfectly ordinary morning.  Until a most extraordinary sound…"],
    ["germanLanguageReformed1996","Silbentrennung im Donaudampfschifffahrtsunternehmen, worauf wartest du?"],
    ["italianLanguage","Raggiungeremo l’orizzonte attraverso questa meravigliosa città."],
    ["russianLanguage","Горизонт. Расскажи, пожалуйста, где спрятано это сокровище?"],
    ["turkishLanguage","İstanbul’un ışıkları, işte İstanbul!"],
    ["standardFrenchLanguage","e\u0301le\u0300ve à l’opéra…  👩🏽‍🚀🚂    Faut-il  partir ?"],
    ["englishLanguage","  W…   \t1\t\t2  item\tThe-next-word\t\t "],
    ["japaneseLanguage","これはとても長い台詞です。『約束』は忘れないよ！ 12月31日。"],
    ["chineseLanguage","功夫是我们真正的本领，遇到困难请停下来。"],
    ["thaiLanguage","ก่อนออกเดินทาง เธออย่าลืมตั๋วรถไฟของเรานะ"],
    ["englishLanguage","لا تنسَ ١٢ مجلدًا. New York 2026! السَّلامُ عليكم"],
    ["englishLanguage","ספרי לי סיפור אחר 2026... (ABC) שָׁלוֹם!"],
    ["englishLanguage","🇯🇵️🇫🇷… 👩‍👩‍👦‍👦e\u0301\t4🧭"],
    ["standardFrenchLanguage","Aujourd’hui, lorsqu’il retrouvera l’écharpe, presqu’île et jusqu’ici."],
    ["englishLanguage","...\t-…-–...   "],
    ["englishLanguage","!?!  "],
    ["englishLanguage","a\u0301\u0302…"],
    ["standardFrenchLanguage",""],
    ["germanLanguageReformed1996","Weiße Straße, WER zuerst ankommt, kauft zwölf süße Klöße."],
  ];
  const each=(index,variant)=>{
    const [language,text]=examples[index];
    const style={fontName:"Wildjess",fontPostScriptName:"WildjessNormal",fontStyleName:"Normal",
      size:variant%3===1?19.235:16,language,tracking:[0,28,-45,15,0][variant%5],
      horizontalScale:variant%4===2?83:100,fontCaps:variant%8===5?"allCaps":"normal",
      ligature:variant%5!==3,syntheticBold:variant%4===0};
    const split=variant%6===4||variant%6===2;
    const edge=split?Math.floor(text.length*.37):text.length;
    const join=split?Math.floor(text.length*.76):text.length;
    const vertical=variant%8===7;
    const rows=[{text:text.slice(0,edge),style,vertical}];
    if(split)rows.push({text:text.slice(edge,join),style:{...style,size:13.9,kerning:variant%4===2?74:0},vertical},
      {text:text.slice(join),style:{...style,horizontalScale:96},vertical});
    const rules=variant%4>=1?{wordSize:4,pre:2,post:2,zone:variant%3===0?36:0,capitalized:variant%5!==2}:null;
    const width=[1,52,84,110.5,121,147,178,201,246,340,930][(variant+index)%11];
    const indent=variant%3===1?17.4:0,flow=variant%5===3?i=>({total:(i%4)*14.31}):null;
    return {rows,rules,vertical,width,indent,flow,text,hanging:variant%3===2,resolution:variant%5===4?120:72};
  };
  return {examples,each};
};
