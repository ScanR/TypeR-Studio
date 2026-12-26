"use strict";
// Reproduce dragging a freeform path and adjusting character spacing.
// Report the public layout API, including its per-recipe normalisation.
module.exports=function sfx(recipe){
  const PS=TypeRPhotoshop,S=TypeRSFX;
  const doc=PS.ops.addDoc({name:"Letters",path:"new://effects",width:1440,height:2240,resolution:212,layers:[]});
  try{
    const out={},word="WHA-BOOOOOOOOOOOOM!!";
    for(const [name,path,index] of [["arc","arc",2],["wave","wave",5],["longPath","free",4]]){
      const r=recipe(S,path,word,index);
      if(name==="longPath")r.path.points=r.path.points.filter((p,i)=>i%5===0);
      S.layoutOf(r);
      const placements=[],frames=180,t=performance.now();
      let count=0;
      for(let f=0;f<frames;f++){
        r.spacing=f*0.25-20;r.angle=f*0.65-43;
        const placed=S.layoutOf(r);
        count+=placed.letters.length;
        if(f%30===0)placements.push(placed);
      }
      const elapsed=performance.now()-t;
      const probes=placements.flatMap(({letters,guide,total})=>[total,...guide.flat(),...letters.flatMap(l=>[...l.center,l.rot,l.size])]);
      if(!count||!probes.every(Number.isFinite))throw Error("Invalid SFX layout");
      out[name]={ms:elapsed,frames,count,points:probes.length,
        checksum:probes.reduce((sum,v)=>sum+Math.abs(v),0)};
    }
    return out;
  }finally{PS.ops.closeDoc(doc);}
};
