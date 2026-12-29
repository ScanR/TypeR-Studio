"use strict";
// The privileged script of the editor for one platform. The build embeds
// it. An automation build can also run it from a file, without relinking:
//   node scripts/editor.cjs /tmp/editor.js && TYPER_TEST_EDITOR=/tmp/editor.js ...
const fs=require("node:fs"),path=require("node:path");
const loadSource=name=>fs.readFileSync(path.join(__dirname,"..",name),"utf8");
const bridge=name=>loadSource("bridge/"+name+".js");
function editor(platform){
  const desktop=[bridge("runtime")];
  if(platform==="linux")desktop.push(bridge("spans"));
  if(platform!=="win32")desktop.push(bridge("clipboard"));
  desktop.push(bridge("engine"),bridge("crew"),loadSource("../../web/raster-kernels.js"),bridge("raster"));
  if(platform==="linux")desktop.push(bridge("layers-cpu"));
  if(platform==="darwin"){
    desktop.push("{const VERTEX="+JSON.stringify(loadSource("raster/src/styles/layers.vert"))+
      ",FRAGMENT="+JSON.stringify(loadSource("raster/src/styles/layers.frag"))+";",bridge("layers"),"}");
  }
  desktop.push(...["layout","tiles","psd","local-ai","upscale","accounts"].map(bridge));
  if(platform!=="win32")desktop.push(bridge("large"));
  desktop.push(...["files","recovery","fonts","photoshop"].map(bridge));
  const setup=desktop.join("\n")+"\n";
  new Function("platform","credential","menuKey","nativeInstaller","origin",'"use strict";\n'+setup);
  return setup;
}
module.exports={editor};
if(require.main===module)fs.writeFileSync(path.resolve(process.argv[2]),editor(process.argv[3]||process.platform));
