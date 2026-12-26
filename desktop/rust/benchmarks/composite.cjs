"use strict";
// Use actual layer compositor entry points and 2.8 million complete RGBA
// samples. Hash after each step, outside the measurement.
module.exports=async function composite(){
  const w=1400,h=2000;
  let seed=1383;
  const pixels=()=>{
    const p=new Uint8ClampedArray(w*h*4);
    for(let i=0;i<p.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      p[i]=seed>>>24;
    }
    return p;
  };
  const backdrop=pixels(),src=pixels(),out={},engine=window.TypeRComposite;
  const hash=async p=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",p)),v=>v.toString(16).padStart(2,"0")).join("");
  const limits=engine.ranges({compositeGrayBlendSource:[0,31,255,255],
    compositeGraphBlendDestinationRange:[1,60,205,255],
    ranges:[{sourceRange:[6,19,201,245],destRange:[3,19,232,245]}]});
  for(const [name,op] of [
    ["hue",p=>engine.adjust(p,{type:"hue/saturation",master:{hue:-16,saturation:45,lightness:8}})],
    ["curves",p=>engine.adjust(p,{type:"curves",channels:[[{input:0,output:18},{input:124,output:190},{input:237,output:248}]]})],
    ["vivid",p=>engine.mix(p,backdrop,"vivid light",null,.8,-31,128,w)],
    ["blendIf",p=>engine.mix(p,backdrop,"linear light",limits,.82,-31,128,w)],
    ["dissolve",p=>engine.mix(p,backdrop,"dissolve",null,.73,0,0,w)]
  ]){
    const p=src.slice();
    const t=performance.now();
    op(p);
    const ms=performance.now()-t;
    out[name]={ms,hash:await hash(p)};
  }
  for(const type of ["linear","radial","angle"]){
    const spec={type,method:"classic",start:[104,671],end:[985,1928],dither:true,
      stops:[{at:0,r:23,g:14,b:28},{at:.44,r:223,g:8,b:116},{at:1,r:127,g:245,b:94}]};
    const t=performance.now();
    const {canvas}=TypeRPhotoshop.renderGradient(spec,{left:0,top:0,width:w,height:h});
    const ms=performance.now()-t;
    const p=canvas.getContext("2d").getImageData(0,0,w,h).data;
    out[type]={ms,hash:await hash(p)};
    canvas.width=canvas.height=1;
  }
  return out;
};
