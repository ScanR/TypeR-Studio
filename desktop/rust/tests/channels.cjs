"use strict";
// A chapter page with loose lettering, each area of ink surrounded by
// transparent margins. Mix knockout, negative placement and both masks.
function makeChannels({kind,width,height,layers=8,gray=false,trim=true,large=false,root=true}){
  let seed=76237;
  const rand=()=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>24;
  function picture(w,h,pattern="paper",mono=gray){
    const data=new Uint8ClampedArray(4*w*h);
    for(let i=0,y=0;y<h;y++)for(let x=0;x<w;x++,i+=4){
      const k=pattern==="runs"?Math.floor(x/[1,2,3,4,125,126,127,128,129,130,131,256,257][y%13])&255
        :pattern==="paper"?((x+x*y*3)%37<5?x%256:255):rand();
      const transparent=pattern==="text"&&(x<3||x>w-7||y<5||y>h-3||Math.floor(x*.077)%2||Math.floor(y*.057)%2);
      let a=pattern==="alpha"||pattern==="text"?rand():255;
      if(pattern==="blank"||transparent||pattern==="pin"&&(x!==Math.floor(w/2)||y!==h-1))a=0;
      data[i]=k;data[i+1]=mono?k:rand();data[i+2]=mono?k:rand();data[i+3]=a;
    }
    return {width:w,height:h,data,typerImage:true};
  }
  function layer(i){
    const w=kind==="tiny"?1+(i%6):kind==="runs"?130*nth(i):kind==="dense"?312+i%3:163+i%21;
    const h=kind==="tiny"?1+((i>>2)%8):kind==="dense"?169+i%7:93+i%19;
    const mode=kind==="runs"?"runs":["text","blank","pin","alpha","paper"][i%5];
    const v={name:"Lettering "+i,top:i*117%height-16,left:i*37%width-12,
      opacity:i%11===2?.37:1,blendMode:i%13===1?"multiply":"normal",
      imageData:picture(w,h,mode,kind!=="colours"&&gray)};
    function nth(n){return 1+n%5;}
    const mask=(n)=>({top:n?0:-17,left:n?12:19,defaultColor:n?0:255,
      disabled:i%19===4,userMaskDensity:.4,imageData:picture(w+n,h-1+n||3,"paper",true)});
    if(i%4===0||i%4===3)v.mask=mask(0);
    if(i%4>=2)v.realMask=mask(1);
    if(i%4===3)v.mask.fromVectorData=true;
    return v;
  }
  const children=[];
  if(kind!=="groups")children.push({name:"Base",imageData:picture(width,height,kind==="runs"?"runs":"paper")});
  for(let i=0;i<layers;i+=4){
    const more=Array.from({length:Math.min(4,layers-i)},(_,k)=>layer(i+k));
    if(i%8===0)children.push({name:"Scene "+i,opened:false,children:more});
    else children.push(...more);
  }
  const psd={width,height,colorMode:gray?1:3,bitsPerChannel:8,children};
  if(root)psd.imageData=picture(width,height,kind==="runs"?"runs":"alpha",kind!=="colours"&&gray);
  return {psd,options:{trimImageData:trim,psb:large}};
}
module.exports=makeChannels;
