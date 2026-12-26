"use strict";
module.exports=function dialogue(seed,count){
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>8)/16777216;
  const cx=441+rand()*2,cy=832+rand()*2;
  const rx=38+rand()*159,ry=47+rand()*206;
  const top=Math.floor(cy-ry),height=Math.ceil(2*ry),runs=[];
  for(let i=0;i<height;i++){
    const dy=(top+i+.5-cy)/ry;
    const dx=Math.abs(dy)<1?Math.sqrt(1-dy*dy)*rx:0;
    const l=Math.round(cx-dx),r=Math.round(cx+dx);
    runs.push(Math.abs(dy)>=1?[]:rand()<.11?[l-26,l-11,l,r,r+3,r+10]:[l,r]);
  }
  const size=12+24*rand(),hyphen=.35*size;
  const words=Array.from({length:count},(_,i)=>{
    const hy=rand()<.26&&i!==count-1;
    return {hy,w:(1+Math.floor(rand()*10))*.6*size,gap:hy||i===count-1?0:.3*size};
  });
  const ends=words.flatMap((_,i)=>i===count-1||i%4===1?[i+1]:[]);
  const text={words,hyphen,lead:1.26*size,asc:.74*size,desc:.17*size};
  const bubble={runs,height,top};
  const own={left:cx-48,right:cx+48,top:cy-12,bottom:cy+12};
  const others=[{left:cx+61,right:cx+105,top:cy+22,bottom:cy+47},
                {left:cx-45,right:cx+15,top:cy-70,bottom:cy-38}];
  return {cx,cy,bubble,text,own,others,ends,size};
};
