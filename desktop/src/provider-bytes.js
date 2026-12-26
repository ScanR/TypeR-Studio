// Byte handling shared by the desktop processes and isolated provider pages.
"use strict";
const png = bytes => [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
const tag = (bytes,at,text) => [...text].every((ch,i)=>bytes[at+i]===ch.charCodeAt(0));
const webp = bytes => tag(bytes,0,"RIFF") && tag(bytes,8,"WEBP");
const join = (chunks,size) => {
  const output = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { output.set(chunk,at); at += chunk.byteLength; }
  return output;
};
const decode = bytes => new TextDecoder().decode(bytes);
const base64 = bytes => {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  let text = "";
  for (let i=0;i<bytes.length;i+=32768) text += String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(text);
};
const unbase64 = data => {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(data);
  const text = atob(data), output = new Uint8Array(text.length);
  for (let i=0;i<text.length;i++) output[i]=text.charCodeAt(i);
  return output;
};
const digest = async text => {
  const value = await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(value),byte=>byte.toString(16).padStart(2,"0")).join("");
};
module.exports = {png,tag,webp,join,decode,base64,unbase64,digest};
