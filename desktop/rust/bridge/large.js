// WebKit rejects Blob reads above 100 MiB, including in workers and
// after structured clone. Bypass that single-read limit for the local
// editor only. Keep the Blob itself immutable and preserve normal slices.
;(()=>{
  const {arrayBuffer,slice,text,bytes}=Blob.prototype;
  const size=Object.getOwnPropertyDescriptor(Blob.prototype,"size").get;
  const limit=100*1024*1024,block=16*1024*1024;
  async function collect(blob,length){
    const data=new Uint8Array(length);
    for(let i=0;i<length;i+=block){
      const end=Math.min(i+block,length);
      const part=await arrayBuffer.call(slice.call(blob,i,end));
      if(part.byteLength!==end-i)throw new DOMException("Incomplete Blob","NotReadableError");
      data.set(new Uint8Array(part),i);
    }
    return data;
  }
  Blob.prototype.arrayBuffer=async function(){
    const n=size.call(this);
    if(n<=limit)return arrayBuffer.call(this);
    return (await collect(this,n)).buffer;
  };
  if(bytes)Blob.prototype.bytes=async function(){
    const n=size.call(this);
    return n<=limit?bytes.call(this):collect(this,n);
  };
  if(text)Blob.prototype.text=async function(){
    const n=size.call(this);
    if(n<=limit)return text.call(this);
    const decoder=new TextDecoder();
    const parts=[];
    for(let i=0;i<n;i+=block){
      const data=await arrayBuffer.call(slice.call(this,i,i+block));
      parts.push(decoder.decode(data,{stream:true}));
    }
    parts.push(decoder.decode());
    return parts.join("");
  };
})();
