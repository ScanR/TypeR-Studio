"use strict";
// Convert the bundled faces to SFNT with the same pinned WOFF2 reader as
// Font Fixer. Compress the font outlines with the shaping module. They are
// independent of the larger WOFF2 parser and are never written at runtime.
const fs=require("node:fs"),path=require("node:path");
async function run(){
  const output=process.argv[2];
  const vendor=path.resolve(__dirname,"../../../web/vendor/font-codec.js");
  const codec=Function("require","exports","module","__filename","__dirname",fs.readFileSync(vendor,"utf8")+"\nreturn FontCodec;")(
    require,{},module,vendor,path.dirname(vendor)
  );
  const parts=[];
  function append(name,data){
    const tag=Buffer.from(name);
    const header=Buffer.alloc(6);
    header.writeUInt16LE(tag.length);
    header.writeUInt32LE(data.length,2);
    parts.push(header,tag,data);
  }
  append("shaper",fs.readFileSync(process.argv[3]));
  for(const name of process.argv.slice(4)){
    const bytes=fs.readFileSync(path.resolve(__dirname,"../../../assets/fonts",name+".woff2"));
    const font=await codec.decompress(bytes);
    if(!font?.length)throw Error("Invalid WOFF2 font "+name);
    // The WOFF2 decoder reuses its output buffer on the very next call.
    append(name,Buffer.from(font));
  }
  const zlib=require("node:zlib");
  fs.writeFileSync(path.join(output,"glyphs.br"),zlib.brotliCompressSync(Buffer.concat(parts),{
    params:{[zlib.constants.BROTLI_PARAM_QUALITY]:process.env.PROFILE==="release"?11:6}
  }));
}
run().catch(error=>{console.error(error);process.exitCode=1;});
