"use strict";
module.exports=async function geometry(make){
  const PS=TypeRPhotoshop,{ops}=PS,w=716,h=879;
  const source=await(await fetch("pen.js")).text();
  const begin=source.indexOf('  "use strict";'),end=source.indexOf("  const planOf =");
  if(begin<0||end<=begin)throw Error("Missing geometry methods");
  const tool=Function(source.slice(begin,end)+"return {hitAt,curveOf,flatten,segmentsOf,anchorOf,lineOf,squares};")();
  const doc=ops.newDocument({name:"Outline.psd",width:w,height:h,resolution:72,background:"#ffffff"});
  const paths=make(6662,55,80);
  const anchors=[];
  for(const sub of paths)for(const knot of sub.knots){
    knot.points=knot.points.map(n=>Math.round(n*64)/64);
    anchors.push(tool.anchorOf(knot));
  }
  ops.setWorkPath({paths});
  const zoom=1.5,x=-22,y=34;
  Object.assign(doc.view,{zoom,x,y});
  const rect=document.getElementById("stage").getBoundingClientRect();
  const poses=[];
  for(let i=0;i<1540;i++){
    const [px,py]=i%2?anchors[i*17%anchors.length]:[i*113%575,i*29%411];
    poses.push({clientX:rect.left+x+px*zoom,clientY:rect.top+y+py*zoom,pointerType:["pen","mouse","touch"][i%3]});
  }
  const start=performance.now(),found=[];
  for(const point of poses)found.push(tool.hitAt(point,false));
  const hitMs=performance.now()-start,at=performance.now();
  let labels=0,d;
  for(let i=0;i<18;i++){
    doc.view.zoom=1+i/16;
    const overlay=TypeRDesktop.pen?.overlay(paths,doc.view,5,[],null,-1);
    d=overlay?overlay.line+overlay.plain:tool.lineOf(paths)+tool.squares(anchors,5);
    labels+=d.length;
  }
  const svgMs=performance.now()-at;
  const beginLine=performance.now();
  const polylines=[];
  for(const [index,sub]of paths.entries()){
    if(!sub.knots.length)continue;
    const native=TypeRDesktop.pen?.flatten(paths,index,.1);
    if(native)polylines.push(native);
    else{
      const data=[tool.anchorOf(sub.knots[0])];
      for(let i=0;i<tool.segmentsOf(sub);i++)tool.flatten(tool.curveOf(sub,i),.1,data);
      polylines.push(Float64Array.from(data.flat()));
    }
  }
  const strokeMs=performance.now()-beginLine;
  const rounded=polylines.map(line=>Array.from(line,f=>Math.round(f*1e7)));
  const text=new TextEncoder().encode(JSON.stringify({found,d,labels,rounded}));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",text)),b=>b.toString(16).padStart(2,"0")).join("");
  return {hitMs,svgMs,strokeMs,labels,knots:anchors.length,queries:poses.length,elements:rounded.reduce((s,v)=>s+v.length/2,0),hash};
};
