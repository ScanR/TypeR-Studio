const joinBytes=(...parts)=>{
  const result=new Uint8Array(parts.reduce((n,part)=>n+part.byteLength,0));
  let i=0;
  for(const part of parts) {
    const bytes=ArrayBuffer.isView(part) ? new Uint8Array(part.buffer,part.byteOffset,part.byteLength) : new Uint8Array(part);
    result.set(bytes,i);
    i+=part.byteLength;
  }
  return result;
};
desktop.localAI={
  status:()=>call("local/status"),
  install:(id,model)=>call("local/install",{id:String(id),model}),
  remove:model=>call("local/remove",{model}),
  generate:async (id,{model,prompt,width,height,image,mask})=>{
    if (!(image instanceof Uint8Array) || !(mask instanceof Uint8Array)) return {ok:false,kind:"other",message:"Bad request."};
    const value=await call("local/generate",{id:String(id),model,prompt,width,height,length:image.byteLength},joinBytes(image,mask));
    return value instanceof Uint8Array ? {ok:true,value} : value;
  },
  cancel:id=>send("cancel-local",String(id)),
  onProgress:listener=>listen("local-ai-progress",listener),
};
