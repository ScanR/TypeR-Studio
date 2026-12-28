"use strict";

const assert=require("node:assert/strict"),test=require("node:test");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {compilerOptions}=require("../scripts/distribution.cjs");

test("Packaged crate locations omit local registry paths and preserve caller flags",t=>{
  if(require("node:child_process").spawnSync("cargo",["-V"]).error?.code==="ENOENT")return t.skip("Cargo is not on this runtime host");
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"typer cargo été "));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const prefix="--remap-path-prefix=",registry=path.join(home,"registry","src");
  const base={...process.env,CARGO_HOME:home};
  delete base.RUSTFLAGS;
  delete base.CARGO_ENCODED_RUSTFLAGS;
  fs.writeFileSync(path.join(home,"Cargo.toml"),"[workspace]\n");
  const startup=compilerOptions(base,home);
  const flags=setup=>{
    assert.equal(setup.options[0],"--config");
    assert.ok(setup.options[1].startsWith("build.rustflags="));
    return JSON.parse(setup.options[1].slice("build.rustflags=".length));
  };
  assert.deepEqual(flags(startup),[prefix+registry+"=crates"]);
  for(const name of ["first registry","second"])fs.mkdirSync(path.join(registry,name),{recursive:true});
  const paths=flags(compilerOptions(base,home));
  for(const name of ["first registry","second"])assert.ok(paths.includes(prefix+path.join(registry,name)+"=crates"));
  const plain=compilerOptions({...base,RUSTFLAGS:"-C  opt-level=2 -D warnings"});
  assert.deepEqual(plain.env.CARGO_ENCODED_RUSTFLAGS.split("\x1f"),[...paths,"-C","opt-level=2","-D","warnings"]);
  const custom=["--cfg",'feature="extra"',"--remap-path-prefix="+registry+"=custom crates"];
  const source={...base,RUSTFLAGS:"--unused",CARGO_ENCODED_RUSTFLAGS:custom.join("\x1f")};
  const encoded=compilerOptions(source);
  assert.deepEqual(encoded.options,[]);
  assert.deepEqual(encoded.env.CARGO_ENCODED_RUSTFLAGS.split("\x1f"),[...paths,...custom]);
  assert.equal(source.CARGO_ENCODED_RUSTFLAGS,custom.join("\x1f"));
  fs.writeFileSync(path.join(home,"config.toml"),'[build]\nrustflags="--cfg test_flags"\n');
  assert.deepEqual(compilerOptions(base,home),{options:[],env:base});
});
