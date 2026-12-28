"use strict";
const matrixCases=[
  ["identity",[1,0,0,1,1,4]],["shift",[1,0,0,1,13.2,12.41]],["near",[1,0,0,1,13.6,12.75]],
  ["sub",[1,0,0,1,.5,.5]],["flip",[-1,0,0,1,3,14]],["clockwise",[0,1,-1,0,500,0]],
  ["rotate180",[-1,0,0,-1,40,114]],["slant",[1,.3,0,1,0,0]],["slope",[1,0,.4,1,-6,-3]],
  ["shrink",[.69,0,0,.635,3.35,-42]],["down",[.25,0,0,.25,0,0]],["grow",[1.31,0,0,1.67,1.4,-3.3]],
  ["stretch",[.63,.18,-.21,1.24,32.2,44.5]],["tight",[.64,.15,-.15,.64,13,-1]],
  ["zoom",[1.3,-.55,.55,1.3,15.2,33.9]],["turn",[.6,.8,-.8,.6,3,-2]],
  ["swivel",[Math.cos(.182),Math.sin(.182),-Math.sin(.182),Math.cos(.182),0,0]],
  ["diagonal",[Math.SQRT1_2,Math.SQRT1_2,-Math.SQRT1_2,Math.SQRT1_2,4,50]],
  ["compress",[-.358,.72,.44,.28,17.1,-13]],["grow-odd",[-.58,2.1,1.08,.32,17.1,-13]]
];
async function transform({w,h,matrix,kind="color",mask=false,white=false,crop=0,live=false,noHost=false,offset=[0,0]}){
  const PS=TypeRPhotoshop,ops=PS.ops,canvas=PS.newCanvas(w,h),ctx=canvas.getContext("2d");
  const pic=ctx.createImageData(w,h);
  let seed=97657;
  const next=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)>>>24)&255;
  for(let i=0;i<w*h;i++){
    const x=i%w,y=i/w|0;
    let r=next(),g=next(),b=next(),a=255;
    switch(kind){
      case "flat":r=113;g=213;b=48;break;
      case "lines":r=g=b=(x*3+y*5)%9<2?255:0;break;
      case "alpha":a=next();break;
      case "cross":r=g=b=x===y||x===2||y===3?255:0;break;
      case "grid":r=x&255;g=y&255;b=0;break;
      case "bars":r=x%2?255:0;g=y%2?255:0;b=(x+y)%2?255:0;break;
    }
    if(x<crop||y<crop||x>=w-crop||y>=h-crop)a=0;
    pic.data.set([r,g,b,a],i*4);
  }
  ctx.putImageData(pic,0,0);
  const [left,top]=offset;
  const layer={id:71234,kind:"raster",name:"base",visible:true,opacity:1,blend:"normal",isBackground:false,
     bitmap:canvas,dx:0,dy:0,left,top};
  if(mask)layer.mask={left,top,right:left+w,bottom:top+h,canvas,defaultColor:white?255:0};
  const doc=ops.addDoc({name:"measure.png",path:"new://transform-"+w,width:w,height:h,resolution:72,layers:[layer]});
  const orig=TypeRDesktop.transformPicture;
  let handled=0;
  if(orig)TypeRDesktop.transformPicture=noHost?null:(...args)=>{
    const ok=orig(...args);
    if(ok)handled++;
    return ok;
  };
  try{
    const before=performance.now();
    const part=ops.pixelBox(layer,doc);
    const start=performance.now();
    ops.transformLayers([layer.id],matrix,"Free Transform");
    const placed=performance.now();
    const out=doc.state.layers[0],target=mask?out.mask.canvas:out.bitmap;
    const pixels=target.getContext("2d").getImageData(0,0,target.width,target.height).data;
    const read=performance.now();
    const image=await new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result.split(",")[1]);f.readAsDataURL(new Blob([pixels]));});
    return {image,part:[part.left,part.top,part.right,part.bottom],box:[mask?out.mask.left:out.left,mask?out.mask.top:out.top,target.width,target.height],
      handled,ms:[start-before,placed-start,read-placed]};
  }finally{if(orig)TypeRDesktop.transformPicture=orig;ops.closeDoc(doc);}
}
// Samples on either side of a half pixel, far from the page origin,
// and outside the two edges meeting at a sharp corner. Expected alpha
// is ordered TL, TR, BL, BR and then left, right, top, bottom midpoints.
const edgeCases=[
  ["just inside",80,100,[1.5,0,0,1.5,.4981,.4981],[128,0,0,0,128,0,128,0]],
  ["exact tie",80,100,[1.5,0,0,1.5,.5,.5],[0,0,0,128,0,128,0,128]],
  ["inverted",80,100,[1.3,0,0,-1.3,.5,130.5],[0,0,0,128,0,128,0,128]],
  ["turned",80,100,[0,.75,-.75,0,75.5,.5],[0,0,0,128,0,128,0,128]],
  ["translated",93,67,[.975,0,0,.975,124.32499,-337.82501],[0,0,128,0,128,0,0,210],[-127,347]],
  ["far away",93,67,[1.1,0,0,1.1,-5689.8,-2651.6],[128,128,51,51,128,204,128,51],[5173,2411]],
  ["acute",151,163,[.530330086,.530330086,.486760796,.516879026,.785532622,.794229709],[23,0,0,0,0,0,0,0]],
  ["oblique",151,163,[.742661997,.104657336,.694401949,.148006529,.824959758,.557455685],[43,0,0,29,0,0,0,0]]
].map(([name,w,h,matrix,alpha,offset])=>({spec:{name,w,h,matrix,kind:"flat",offset},alpha}));
module.exports={matrixCases,edgeCases,transform};
