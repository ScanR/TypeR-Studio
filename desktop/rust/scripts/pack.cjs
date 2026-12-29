// Build time only. Use Electron's exact allowlist, including its commercial font
// exclusions. The Rust executable serves these bytes straight from its image.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const z = require("node:zlib");
const { REPO, describe } = require("../../scripts/site-files");
const pkg = require("../../package.json");
const [out, version] = process.argv.slice(2);
if (pkg.version !== version) throw Error("Match the Rust and desktop versions before packaging");
// The two versions have a large identical prefix and many shared
// function bodies. One Brotli stream lets the scalar fallback reuse them.
// Put SIMD first so capable machines can stop inflating after that module.
const kernels=["raster.wasm","raster-scalar.wasm"].map(name=>fs.readFileSync(path.join(out,name)));
const sizes=Buffer.alloc(8);
for(const [i,bytes] of kernels.entries()){
  if(!WebAssembly.validate(bytes))throw Error("Invalid WebAssembly raster engine");
  sizes.writeUInt32LE(bytes.length,i*4);
}
const previous = require("./pack-cache.cjs");
previous.store(out, "kernels.br", process.env.PROFILE === "release" ? 11 : 7, Buffer.concat(kernels), sizes);
const { id, files } = describe();
// The editor requests these scripts and style sheets on every launch.
// Keep their exact bytes and separate URLs. Compress the static tags in
// document order so related helpers can share the same dictionary.
function startupFiles(){
  const page=fs.readFileSync(path.join(REPO,"web/index.html"),"utf8");
  const tags=page.matchAll(/^\s*<(?:script src|link rel="stylesheet" href)="([^"]+)"/gm);
  const names=["web/desktop.css","web/desktop.js"];
  for(const [,src] of tags)names.push(path.posix.normalize("web/"+src.split("?")[0]));
  // A worker can request these again after the page has loaded. Keep
  // them independently readable even when the shared stream is gone.
  const shared=new Set(["web/screentones.js","web/deform.js","web/brush-engine.js","web/patch-blend.js","web/inpaint.js"]);
  return new Set(names.filter(name=>files[name]&&!shared.has(name)&&/\.(?:css|js)$/.test(name)));
}

// Keep related translations together and put French and the panel's
// default language at the front. Decoding stops after the requested file.
const languages=["messages","fr","es","it","pt","de","tr","nl","id","pl","vi","zh","ja","ko","ar","ru","uk","th"];
function languageOrder(name){
  const code=name.match(/^web\/(?:strings\/(?:guide\/|sfx\/)?|panel\/locale\/)([a-z]+)(?:_|\.)/)?.[1];
  const rank=languages.indexOf(code);
  return rank<0?languages.length:rank;
}

async function bundleAssets() {
  const groups = new Map(), jobs = [], startup=startupFiles(), locales = new Map();
  function append(folder,info,bytes,compress,keys) {
    let job = folder && groups.get(folder);
    const limit=folder==="startup"?6*1024*1024:1024*1024;
    // Keep random reads cheap even near the end of a translation group.
    if (!job || job.size + bytes.length > limit || (keys && job.entries.length===6)) {
      jobs.push(job = { entries: [], size: 0, compress, keys });
      if (folder) groups.set(folder, job);
    }
    job.entries.push({info, bytes, skip:job.size});
    job.size+=bytes.length;
  }
  const remaining=Object.keys(files).filter(name=>!startup.has(name));
  remaining.sort((a,b)=>languageOrder(a)-languageOrder(b));
  for (const file of [...startup,...remaining]) {
    const info=files[file];
    const name = path.join(REPO, file);
    if (!fs.lstatSync(name).isFile() || !fs.realpathSync(name).startsWith(fs.realpathSync(REPO) + path.sep))
      throw Error("Unsupported site file " + file);
    const bytes = fs.readFileSync(name);
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== info.sha256)
      throw Error("Content changed during build " + file);
    // Trying a small PNG is worthwhile when it still has repeated
    // chunks. Keep larger images and all range-requested videos directly
    // readable. The 4% cutoff below leaves compact PNGs untouched.
    const picture = info.size <= 256 * 1024 && /\.png$/i.test(file);
    const compress = info.size >= 640 && (picture || /\.(js|mjs|css|html|json|svg|wasm|txt|properties)$/i.test(file));
    const initial=compress&&startup.has(file);
    const folder = initial?"startup":compress && file.match(/^web\/(?:strings\/(?:(?:guide|sfx)\/)?|panel\/locale\/)/)?.[0];
    if (!folder || initial) append(folder,info,bytes,compress);
    else {
      if (!locales.has(folder)) locales.set(folder,[]);
      locales.get(folder).push({info,bytes});
    }
  }
  for(const [folder,entries] of locales){
    const split=require("./pack-locales.cjs")(entries,folder==="web/panel/locale/");
    let keys;
    if (split) {
      // The dictionary must precede the entries that refer to its range.
      keys={size:split.shared.length};
      jobs.push({entries:[{info:keys,bytes:split.shared,skip:0}],compress:true,dictionary:true});
    }
    entries.forEach(({info,bytes},i)=>append(folder,info,split?split.parts[i]:bytes,true,keys));
  }
  const brotli = require("node:util").promisify(z.brotliCompress);
  const quality = process.env.PROFILE === "release" ? 11 : 9;
  const cache = previous(out, "assets.brpack", quality);
  const pieces = await Promise.all(jobs.map(async job => {
    const raw = Buffer.concat(job.entries.map(e => e.bytes));
    if (!job.compress) return raw;
    const packed = cache.lookup(raw) || await brotli(raw, {params:{[z.constants.BROTLI_PARAM_QUALITY]:quality}});
    if (!job.keys && !job.dictionary && packed.length >= raw.length * 0.96) return raw;
    job.compressed = true;
    job.raw = raw;
    return packed;
  }));
  let offset = 0;
  jobs.forEach((job,i)=>{
    const stored = pieces[i].length;
    if (job.compressed) cache.record(job.raw, pieces[i], offset);
    for (const {info,skip,bytes} of job.entries) {
      if (job.keys) {
        const {offset:start,stored:length,size}=job.keys;
        info.splice=[start,length,size,bytes.length];
      }
      if (job.compressed) Object.assign(info,{offset,stored,skip});
      else Object.assign(info,{offset:offset+skip,stored:info.size});
    }
    offset += stored;
  });
  const builtAt = process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now();
  fs.writeFileSync(path.join(out, "assets.brpack"), Buffer.concat(pieces));
  cache.finish();
  const index=Buffer.from(JSON.stringify({ id, builtAt, files, minShell: pkg.minContentShell, startup:[...startup] }));
  fs.writeFileSync(path.join(out, "assets.json"),index);
  packed("index.br",index);
}
bundleAssets().catch(error=>{console.error(error);process.exitCode=1;});
// Pin the same wheel set and revision as the Electron GPU backend. Include
// only the packages for the build target, including in cross builds.
const platform = {windows:"win32",macos:"darwin"}[process.env.CARGO_CFG_TARGET_OS] || "linux";
const bundle = file => {
  const files = require("../../src/" + file + ".json")[platform] || [];
  const revision = crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex");
  return {files, revision};
};
fs.writeFileSync(path.join(out, "gpu.json"), JSON.stringify({cuda:bundle("upscale-cuda"),trt:bundle("upscale-trt")}));
// The same network codecs as the existing application. Bundle an explicit
// list of local, browser-safe modules with no runtime module resolution.
for (const [service,modules] of Object.entries({
  firefly:["firefly-models","firefly-credits","firefly-session-context","firefly-client"],
  gemini:["gemini-protocol","gemini-core"]
})) {
  const sources=["provider-bytes",...modules].map(id=>{
    const code=fs.readFileSync(path.join(__dirname,"../../src",id+".js"),"utf8");
    return "modules["+JSON.stringify("./"+id)+"]=(module,require)=>{\n"+code+"\n};";
  });
  const source=[
    "const modules=Object.create(null),loaded=Object.create(null);",
    ...sources,
    "const require=id=>{if(!loaded[id]){const m=loaded[id]={exports:{}};modules[id](m,require);}return loaded[id].exports;};",
    fs.readFileSync(path.join(__dirname,"../bridge/provider.js"),"utf8")
  ].join("\n");
  new Function("provider","nonce","origin",source);
  fs.writeFileSync(path.join(out,service+".js"),source);
  packed(service+".br",Buffer.from(source));
}
// Keep the entry point, per-launch secrets and test driver in the host.
// The invariant code is one Brotli stream for that platform. Do not mix
// the panel or remote provider code into this privileged closure.
function packed(name,raw){
  const length=Buffer.alloc(4);
  length.writeUInt32LE(raw.length);
  previous.store(out,name,process.env.PROFILE==="release"?11:6,raw,length);
}
packed("editor.br",Buffer.from(require("./editor.cjs").editor(platform)));
const layout=fs.readFileSync(path.join(out,"wasm/wasm32-unknown-unknown/production/typer_layout.wasm"));
if(!WebAssembly.validate(layout))throw Error("Invalid WebAssembly layout engine");
packed("layout.br",layout);
