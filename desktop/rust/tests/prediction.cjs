"use strict";
module.exports=function prediction(seed,classes=4,full=false){
  let x=seed+1;
  const rand=()=>((x=Math.imul(x,1664525)+1013904223>>>0)/4294967296);
  const event=(n)=>Math.floor(n*rand());
  const width=full?1800:event(375)+65,height=full?2400:event(460)+110;
  const inputW=full?960:(2+event(5))*32,inputH=full?1280:(1+event(6))*32;
  const padX=event(16),padY=event(16);
  const tile={x:full?0:event(44),y:full?0:event(31),width,height,inputW,inputH,padX,padY,
    sx:(inputW-2*padX)/width,sy:(inputH-2*padY)/height,detail:seed%2===0};
  const channels=full?32:1+event(18),pw=inputW/4,ph=inputH/4;
  const n=full?25200:107+event(131),fields=4+classes+channels;
  const boxes={dims:[1,fields,n],data:new Float32Array(fields*n)};
  const proto={dims:[1,channels,ph,pw],data:Float32Array.from({length:channels*pw*ph},()=>rand()*4-2)};
  const data=boxes.data;
  for(let i=0;i<n;i++){
    data[i]=(1.15*rand()-.08)*inputW;
    data[n+i]=(1.15*rand()-.08)*inputH;
    data[2*n+i]=(0.015+0.12*rand())*inputW;
    data[3*n+i]=(0.01+0.05*rand())*inputH;
    if(i>0&&i%5===0)for(let k=0;k<4;k++)data[k*n+i]=data[k*n+i-1];
    if(!full||i<197)data[(4+event(classes))*n+i]=i%4===0?.75:Math.round(30*rand())/30;
    if(i%11===5)data[4*n+i]=data[4*n+i]+.25;
    for(let k=4+classes;k<fields;k++)data[k*n+i]=i%11===0?0:8*rand()-4;
  }
  const stride=tile.x+width+1;
  const mask=new Uint8Array((height+tile.y+3)*stride);
  for(let i=0;i<mask.length;i+=413)mask[i]=1;
  return {tile,boxes,proto,threshold:.3,classes,mask,stride};
};
