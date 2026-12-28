// Only opaque IDs cross back to the editor for models and output folders.
const upscaleAction=(action,key)=>call("upscale/"+action,{key});
desktop.upscale={
  output:()=>upscaleAction("output"),
  savePng:(id,name,bytes)=>call("upscale/save-png",{id,name},bytes),
  saveCanvas:(id,name,{width,height,pixels})=>sendCanvas("upscale/save-canvas",{id,name,width,height},pixels),
  async encodeCanvas({width,height,pixels},signal){
    const png=await sendCanvas("encode/canvas",{width,height},pixels,signal);
    if(!png?.byteLength)throw new DOMException("Invalid PNG output","DataError");
    const blob=new Blob([png],{type:"image/png"});
    retirePixels(png);
    return blob;
  },
  closeOutput:id=>send("close-output",id),
  status:()=>upscaleAction("status"),
  choose:()=>upscaleAction("choose"),
  install:()=>upscaleAction("install"),
  remove:()=>upscaleAction("remove"),
  read:key=>upscaleAction("read",String(key)),
  installTorch:gpu=>upscaleAction("torch-install",!!gpu),
  removeTorch:gpu=>upscaleAction("torch-remove",!!gpu),
  loadTorch:(key,gpu)=>upscaleAction(gpu?"torch-gpu-load":"torch-load",key),
  addModels:()=>upscaleAction("model-add"),
  removeModel:key=>upscaleAction("model-remove",key),
  readModel:key=>upscaleAction("model-read",key),
  installRuntime:()=>upscaleAction("runtime"),
  installTrt:()=>upscaleAction("trt-install"),
  removeTrt:()=>upscaleAction("trt-remove"),
  loadTrt:key=>upscaleAction("trt-load",String(key)),
  installCuda:()=>upscaleAction("cuda-install"),
  removeCuda:()=>upscaleAction("cuda-remove"),
  loadCuda:key=>upscaleAction("cuda-load",String(key)),
  cudaTile:({width,height,bytes})=>call("upscale/cuda-tile",{width,height},bytes),
  stopCuda:()=>send("stop-upscale"),
  cancel:()=>send("cancel-upscale"),
  onProgress:listener=>listen("upscale-progress",listener),
};
