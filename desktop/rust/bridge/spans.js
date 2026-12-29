// A packed body ends with 9-byte records (offset, span, fill), then
// the count and the original size, both little-endian u32. The optional
// output is a fresh range of the final allocation, never caller data.
function expandFile(bytes,output){
  const n=bytes.byteLength;
  const bad=()=>{throw new DOMException("Invalid span","NotReadableError");};
  if(n<17)bad();
  const view=new DataView(bytes.buffer,bytes.byteOffset,n);
  const length=view.getUint32(n-4,true);
  if(length<262144||length>67108864||length<=n)bad();
  const count=view.getUint32(n-8,true);
  const stop=n-8-count*9;
  if(count===0||count>65536||stop<0)bad();
  if(output&&output.byteLength!==length)bad();
  const result=output||new Uint8Array(length);
  let from=0,to=0;
  for(let i=stop;i<n-8;i+=9){
    const at=view.getUint32(i,true),size=view.getUint32(i+4,true);
    const limit=from+at-to;
    if(!size||at<to||size>length-at||limit>stop)bad();
    if(at!==to)result.set(bytes.subarray(from,limit),to);
    const value=bytes[i+8];
    if(value)result.fill(value,at,at+size);
    from=limit;
    to=at+size;
  }
  if(stop-from!==length-to)bad();
  result.set(bytes.subarray(from,stop),to);
  return result;
}
