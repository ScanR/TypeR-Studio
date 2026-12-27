"use strict";
module.exports=function paths(seed,n,per=35){
  let x=seed;
  const rand=()=>((x=Math.imul(x,1664525)+1013904223>>>0)/4294967296);
  const items=[];
  for(let i=0;i<n;i++){
    const at=i%8*64+43,base=Math.floor(i/8)*61+45;
    const count=i===1?1:i===3?0:per+i%3,knots=[];
    for(let k=0;k<count;k++){
      const a=2*Math.PI*k/count;
      const rx=rand()*11+14,ry=rand()*8+12;
      const p=at+rx*Math.cos(a),q=base+ry*Math.sin(a);
      const dx=rand()*12-6,dy=rand()*12-6;
      knots.push({linked:k%3!==0,points:k%7===1?[p,q,p,q,p,q]:[p+dx,q+dy,p,q,p-dx,q-dy]});
    }
    items.push({knots,open:i%3===0,operation:"exclude"});
  }
  if(items.length>6&&per>7){
    const [a,b]=items[0].knots;
    items[0].knots[2]={...a};
    items[0].knots[3]={...b};
    items[4].knots[4].points=[0,0,0,0,0,0];
    items[6].knots[0]={linked:false,points:[-307.25,.25,17.625,-31.375,154.6,249.36]};
  }
  return items;
};
