"use strict";
// macOS 14+, with the instrumented Electron reference. The packaged launcher
// and the installed Rust copy are both confined to the synthetic profile.
const { start } = require("../benchmarks/common.cjs");
const { workspace, wait } = require("./driver.cjs");
const { execFileSync, spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const bridge = process.argv[2];
delete process.env.ELECTRON_RUN_AS_NODE;
if (process.platform !== "darwin" || !bridge || !path.isAbsolute(bridge)) throw Error("Pass the absolute path to the Mac transition executable");
const work = workspace();
const profile = path.join(work.profile,"TypeR Studio Rust");
const rust = path.join(work.profile,"Applications/TypeR Studio Rust.app/Contents/MacOS/typer-studio");
const receipt = path.join(profile,"electron-import.json");
const log = path.join(work.profile,"transition.log");
function stopCopy() {
  if (!fs.existsSync(work.profile)) return;
  const processes = execFileSync("/bin/ps",["-axo","pid=,command="],{encoding:"utf8"});
  for(const line of processes.split("\n")){
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (match && (match[2]===rust || match[2]===fs.realpathSync.native(work.profile)+rust.slice(work.profile.length))) process.kill(+match[1],"SIGTERM");
  }
}
(async () => {
  let original, launcher;
  try {
    original = await start("electron", work.profile);
    await original.evaluate(async () => {
      TypeRPhotoshop.ops.newDocument({ name:"Migration.psd",width:123,height:89,resolution:72,background:"#ffffff" });
      TypeRPhotoshop.ops.newLayer("Encre");
      localStorage.setItem("typer.web.test-transfer","Épisode 17");
      await TypeRSession.flush();
    });
    await original.close({flush:true});
    original = null;
    fs.writeFileSync(path.join(work.profile, "updates.json"), '{"auto":false}');
    for (let i=0;i<2;i++) {
      const first = i ? fs.statSync(receipt).mtimeMs : null;
      launcher = spawn(bridge, [], { stdio:"inherit", env: { ...process.env, TYPER_USER_DATA:work.profile, TYPER_EXCHANGE_DIR:path.join(work.dir,"Exchange"), TYPER_NO_UPDATE:"1" } });
      for(let j=0;j<600 && launcher.exitCode===null && !fs.existsSync(log);j++) await wait(100);
      if (fs.existsSync(log)) throw Error(fs.readFileSync(log,"utf8"));
      assert.equal(launcher.exitCode,0);
      assert(fs.existsSync(path.join(profile,"electron-ready")));
      // Photoshop registration follows the editor's ready event.
      const registration = path.join(work.dir,"Exchange/app.json");
      for (let j=0;j<100 && !fs.existsSync(registration);j++) await wait(100);
      const installed = JSON.parse(fs.readFileSync(registration));
      assert.equal(installed.version, require("../../package.json").version);
      assert.equal(installed.path, fs.realpathSync.native(path.resolve(rust,"../../..")));
      fs.unlinkSync(registration);
      const result = JSON.parse(fs.readFileSync(receipt,"utf8"));
      assert(result.rows>=1 && result.settings>=1);
      assert.equal(JSON.parse(fs.readFileSync(path.join(profile,"updates.json"))).auto,false);
      if (i) assert.equal(fs.statSync(receipt).mtimeMs,first);
      console.log(i ? "Reopened without importing twice" : "Packaged transition started Rust", result.rows, result.settings);
      if (!i) {
        stopCopy();
        await wait(800);
        fs.unlinkSync(path.join(profile,"electron-ready"));
      }
    }
  } finally {
    if(original) await original.close();
    if(launcher && launcher.exitCode===null) launcher.kill();
    stopCopy();
    await wait(500);
    work.remove();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
