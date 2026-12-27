"use strict";
module.exports=function move(){
  const PS=TypeRPhotoshop,{ops}=PS;
  const doc=ops.newDocument({name:"Folder.psd",width:800,height:1000,resolution:72,background:"#ffffff"});
  const layers=doc.state.layers.slice(),groups=[];
  const base=doc.state;
  const make=(parent,depth)=>{
    const id=PS.newId(),group={id,kind:"group",group:parent,visible:true,opacity:.77,blend:"pass through",name:"Set"};
    groups.push(id);
    if(depth>0)for(let i=0;i<3;i++)make(group.id,depth-1);
    for(let i=0;i<(depth===0?17:3);i++)layers.push({id:PS.newId(),kind:"raster",group:id,clipping:i%4>1,
      visible:true,opacity:1,name:"Layer",link:i===0?"link-"+groups.length%8:undefined,locked:i%15===2,locks:{position:i%16===7}});
    layers.push(group);
    return id;
  };
  const top=Array.from({length:6},()=>make(null,2));
  const order=new Map(layers.map((l,i)=>[l.id,i+1]));
  const starts=groups.map((id,i)=>[id,groups[(i+7)%groups.length],layers[(i*15)%layers.length].id]);
  doc.state={...doc.state,layers,activeIds:[groups[0]]};
  let checked=0,drops=0,moved=0,checksum=0;
  const add=n=>{checksum=(Math.imul(checksum,31)+n)>>>0;};
  const begin=performance.now();
  for(let turn=0;turn<36;turn++){
    const ids=starts[turn];
    ops.previewOrder(ids,top[(turn+4)%top.length],["above","below","inside"][turn%3]);
    const preview=doc.orderPreview;
    if(preview){
      drops++;
      for(let i=0;i<preview.length;i++){
        const layer=preview[i];
        add(order.get(layer.id));add(order.get(layer.group)||0);add(layer.clipping?1:0);
      }
      checked+=preview.length;
    }
  }
  ops.previewOrder(null);
  const mid=performance.now();
  for(const ids of starts){
    const list=ops.beginLiveMove(ids);
    for(const id of list)add(order.get(id));
    moved+=list.length;
  }
  const end=performance.now();
  ops.endLiveMove(false);doc.state=base;
  return {ms:end-begin,preview:mid-begin,selection:end-mid,layers:layers.length,drops,checked,moved,hash:checksum.toString(16)};
};
