"use strict";
// Repeated group membership queries are issued by drag, copy and merge.
// Include initial indexing and invalidation on a new stack in the timing.
module.exports=function folders(){
  const PS=TypeRPhotoshop,ops=PS.ops;
  let next=1;
  const make=()=>{
    const layers=[{id:next++,kind:"raster",isBackground:true}];
    const groups=[];
    function add(parent,depth){
      const id=next++;
      const folder={id,kind:"group",name:"Set",group:parent,visible:id%13!==1,
        opacity:.7+id%3/10,open:id%9!==2,blend:id%5?"pass through":"multiply"};
      groups.push(id);
      if(depth>0)for(let k=0;k<4;k++)add(id,depth-1);
      const n=depth?3:12;
      for(let i=0;i<n;i++)layers.push({id:next++,kind:"raster",group:id,clipping:i%4>1,visible:true});
      layers.push(folder);
    }
    for(let i=0;i<5;i++)add(null,3);
    return {layers,groups};
  };
  const {layers,groups}=make(),doc={state:{layers}};
  let nodes=0,checksum=0,queries=0;
  const start=performance.now();
  for(let turn=0;turn<2;turn++){
    if(turn)doc.state.layers=layers.map((l,i)=>i===1?{...l,visible:false}:l);
    const index=PS.layerIndex(doc),clip=ops.clipping(doc);
    checksum+=clip.clipped.size+clip.baseOf.size;
    for(const id of groups){
      const members=PS.familyOf(doc.state.layers,id);
      for(const k of members)checksum=(Math.imul(checksum,31)+index.get(k).id)>>>0;
      nodes+=members.size;
      queries++;
    }
  }
  return {ms:performance.now()-start,layers:layers.length,nodes,queries,hash:checksum.toString(16)};
};
