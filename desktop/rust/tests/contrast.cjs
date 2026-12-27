"use strict";
async function exercise({check=false,iterations=20,detail=256}={}){
  const source=await(await fetch("photoshop.js")).text();
  const part=(from,to)=>{
    const start=source.indexOf(from),stop=source.indexOf(to,start+from.length);
    if(start<0||stop<0)throw Error(from+".."+to);
    return source.slice(start,stop);
  };
  const helper=part("const rectFrom = ","\n  });")+"\n  });\n"+
    part("const boundsOfPoints = ","\n  };")+"\n  };\n"+
    part("const insidePolygon = ","\n  };")+"\n  };\n"+
    part("const shapeRows = ","const whiteOnDarkBubble = ")+"\nreturn {darkBubbleLuminance,shapeRows};";
  const methods=Function("window","sampleData",helper);
  const old=methods({},doc=>doc.data);
  const rooms=window.TypeRDesktop?.rooms;
  await window.TypeRDesktop?.rasterReady;
  let calls=0,masks=0;
  const accelerated=rooms?.luminance?methods({TypeRDesktop:{rooms:{
    luminance(...args){
      const value=rooms.luminance(...args);
      if(value===undefined)throw Error("missing colour sampler");
      calls++;return value;
    },
    shape(...args){
      const value=rooms.shape(...args);
      if(!value)throw Error("missing silhouette");
      masks++;return value;
    }
  }}},doc=>doc.data):old;
  if(check&&old===accelerated)throw Error("missing Rust");
  const width=800,height=620;
  const data=new Uint8ClampedArray(width*height*4),doc={width,height,data};
  for(let i=0;i<width*height;i++){
    data[i*4]=(i*17&127);data[i*4+1]=(i*31&127);data[i*4+2]=(i*7&255);data[i*4+3]=255;
  }
  const polygon=(n,index)=>Array.from({length:n},(_,i)=>{
    const a=2*Math.PI*i/n,r=1+0.07*Math.cos(21*a);
    const x=400+Math.cos(a)*345*r+index%31;
    const y=310+Math.sin(a)*291*r-index%7;
    return index%2?{x,y}:[x,y];
  });
  const samples=[];
  if(check){
    const box=(left,top,right,bottom)=>({selectionBounds:{left,top,right,bottom}});
    const trials=[box(0,0,width,height),box(-3,-8,951,339),box(-500,2,63,200),box(-590,-60,-5,-5),
      {cleanPolygon:[[2,1],[9,2],[9,2],[9,8],[6,2],[7,2]]},
      {cleanPolygon:[[0,0],[96,96],[0,96],[96,0]]},
      {cleanPolygon:[[10,10],[106,10],[76,46],[60,46],[60,106],[20,106],[10,10]]}];
    for(let i=0;i<26;i++){
      const n=3+(i*29%113);
      const points=Array.from({length:n},(_,j)=>[(i*167+j*83)%997-62,((j+3)*(i+1)*29)%630-21]);
      if(i%3===0)points[1]=points[0];
      trials.push({cleanPolygon:points});
    }
    for(const n of [3,4,7,10,31,56,128,321,1031])trials.push({cleanPolygon:polygon(n,n)});
    for(const plan of trials){
      const base=old.darkBubbleLuminance(doc,plan);
      const value=accelerated.darkBubbleLuminance(doc,plan);
      if(base!==value)throw Error(JSON.stringify({base,value,plan}));
    }
    const veryLong=accelerated.darkBubbleLuminance(doc,{cleanPolygon:polygon(131073,0)});
    if(!(veryLong>0)&&veryLong!==null)throw Error("large contour");
    for(let c=0;c<=256;c+=4){
      data.fill(c);
      const plan=trials[0],base=old.darkBubbleLuminance(doc,plan);
      const value=accelerated.darkBubbleLuminance(doc,plan);
      if(base!==value)throw Error(JSON.stringify({base,value,c}));
      samples.push(value);
    }
    for(const [w,h]of [[3,1],[13,17],[48,193],[307,411],[1024,1741]]){
      const data=new Uint8Array(w*h);
      for(let y=0;y<h;y++)if(y%5!==4)for(let k=0;k<8;k++)data[y*w+(41*y+7*k)%w]=(y+k)%4+1;
      const selection={bounds:{left:12,width:w,height:h},mask:{data,width:w,height:h}};
      for(const count of[1,2,5,17,21,54,257]){
        const base=old.shapeRows(selection,count),value=accelerated.shapeRows(selection,count);
        if(JSON.stringify(base)!==JSON.stringify(value))throw Error("silhouette "+[w,h,count]);
      }
    }
  }
  const plans=Array.from({length:iterations},(_,i)=>({cleanPolygon:polygon(detail,i)}));
  const start=performance.now();
  const medians=plans.map(plan=>accelerated.darkBubbleLuminance(doc,plan));
  const ms=performance.now()-start;
  const out=medians.map(v=>v==null?"-":v.toFixed(12)).join(" ");
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(out))),n=>n.toString(16).padStart(2,"0")).join("");
  return {ms,hash,checked:calls,masks,dark:samples.filter(v=>v!==null).length,iterations,detail};
}
module.exports=exercise;
