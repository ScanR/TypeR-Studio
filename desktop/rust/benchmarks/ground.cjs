"use strict";
module.exports=async function ground(source){
  // Identical RGBA previews isolate the template search from differences
  // between the two browsers' canvas downsamplers.
  const sourceSize={width:1240,height:1480,channel:"reference"};
  const mock=(w,h)=>{
    const data=new Uint8ClampedArray(w*h*4);
    let current;
    return {getContext:()=>({
      clearRect(){},
      drawImage(plane){current=plane.channel;},
      getImageData(){
        let state=17;
        const rand=()=>((state=Math.imul(state,1664525)+1013904223>>>0)>>>8)/16777216;
        data.fill(current==="hole"?0:255);
        for(let i=0;i<165;i++){
          const tx=Math.floor(w*.031),ty=Math.floor(h*.043);
          const x=Math.floor(rand()*w)+(current==="picture"?tx:0),y=Math.floor(rand()*h)+(current==="picture"?ty:0);
          const a=Math.ceil(rand()*w/13),b=Math.ceil(rand()*h/9);
          const gray=Math.floor(rand()*235);
          for(let j=y;j<Math.min(h,y+b);j++)for(let k=x;k<Math.min(w,x+a);k++){
            if(current==="hole"){if(i%7===0)data[4*(j*w+k)+3]=255;}
            else data.fill(gray,4*(j*w+k),4*(j*w+k)+3);
          }
        }
        return {data};
      }
    })};
  };
  const make=new Function("newCanvas",source+";return fitGround")(mock);
  const judge=make(sourceSize,{channel:"picture"},{channel:"hole"},140.5,90.13);
  const start=performance.now();
  const search=TypeRDesktop.fitGround?judge.searchAsync():judge.search();
  const blocked=performance.now()-start;
  const transform=await search;
  const ms=performance.now()-start;
  if(!transform)throw Error("No alignment");
  const values=transform.concat(judge.error(transform)).map(v=>Math.round(v*1e8));
  return {ms,blocked,hash:JSON.stringify(values)};
};
