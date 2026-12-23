// Exercise the real Flow snap, join, undo and separation without moving the mouse.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const { browser, server, page } = await boot({ temporary: true });
  try {
    const inject = (name, body) => page.route("**/web/" + name, route => route.fulfill({ contentType: "application/javascript", body }));
    const source = name => fs.readFileSync(path.join(__dirname, "../web", name), "utf8");
    await inject("app.js", source("app.js")
      .replace("const joinPages = ", "const joinPages = window.testJoin = ")
      .replace("const spreadParts = ", "const spreadParts = window.testParts = ")
      .replace("const separatePages = ", "const separatePages = window.testSeparate = ")
      .replace("const cornerFits = ", "const cornerFits = window.testFits = "));
    await inject("flow.js", source("flow.js").replace("      drawUnder,",
      "      probe: (pages, x, y) => { slots = pages; return cling(slots[1], x, y, 1).join; }, drawUnder,"));
    await page.reload();
    await page.waitForFunction(() => window.TypeRApp?.booted);
    for (const x of [100, 0]) {
      const result = await page.evaluate(async x => {
        const { app, ops } = TypeRPhotoshop;
        const make = (name, background) => ops.newDocument({ name: name + ".psd", width: 100, height: 140, resolution: 72, background });
        const slot = doc => ({ x: 0, y: 0, w: doc.width, h: doc.height, name: doc.name, doc, sized: true, shown: true });
        const join = async (onto, moved, side, dx, dy) => {
          if (!await testJoin({ onto: slot(onto), moved: slot(moved), side, dx, dy })) throw Error("Join failed: " + side);
          await new Promise(resolve => setTimeout(resolve, 10));
          return app.doc;
        };
        const flow = TypeRFlow.create({ app, PS: TypeRPhotoshop, ops, cornerFits: testFits, options: () => ({ gap: 20 }) });
        const row = await join(make("01", "#ff0000"), make("02", "#00ff00"), "right");
        const three = await join(row, make("03", "#0000ff"), "bottom", 100 - x);
        const fourth = make("04", "#ffff00");
        const pages = [slot(three), slot(fourth)];
        if (flow.probe(pages, 100 - x, 140)) throw Error("Occupied corner");
        if (!testFits(three, x ? 102 : 0, 140, 98, 140) || testFits(three, x ? 99 : 0, 140, 101, 140)) throw Error("Scan size tolerance");
        const snap = flow.probe(pages, x + 2, 139);
        if (snap?.side !== "corner") throw Error("Missed empty corner");
        const four = await join(three, fourth, snap.side, snap.dx, snap.dy);
        const { data, width, height } = ops.reshapePage();
        const sample = (x, y) => Array.from(data.slice((y * width + x) * 4, (y * width + x + 1) * 4));
        const pixels = [sample(50, 70), sample(150, 70), sample(150 - x, 210), sample(x + 50, 210)];
        if (x === 100) {
          ops.newText(102, 210, "WWWW");
          ops.newText(198, 250, "WWWW");
          const file = new File([await TypeRPSD.write(four)], four.name);
          const reopened = await ops.readDetached(file, file.name);
          const b = testParts(reopened)?.corner;
          if (!b || b.left !== 100 || b.right !== 200 || b.top !== 140 || b.bottom !== 280) throw Error("Lost the page rectangle in PSD: " + JSON.stringify(b));
          ops.dropDetached(reopened);
          await testSeparate({ doc: four });
          const split = app.docs.map(d => [d.name, d.width, d.height, d.state.layers.filter(l => l.kind === "text").length]).sort();
          const second = ops.reshapePage(null, app.docs.find(d => d.name === "01-02-03.psd"));
          const i = 4 * (70 * second.width + 150);
          const pageTwo = Array.from(second.data.slice(i, i + 4));
          ops.closeAll();
          return { width, height, pixels, split, pageTwo };
        }
        for (const doc of [four, three, row]) await testSeparate({ doc });
        return { width, height, pixels, names: app.docs.map(d => d.name).sort() };
      }, x);
      assert.equal(result.width, 200);
      assert.equal(result.height, 280);
      assert.deepEqual(result.pixels, [[255,0,0,255], [0,255,0,255], [0,0,255,255], [255,255,0,255]]);
      if (x) {
        assert.deepEqual(result.split, [["01-02-03.psd",200,280,0], ["04.psd",100,140,2]]);
        assert.deepEqual(result.pageTwo, [0,255,0,255]);
      }
      else assert.deepEqual(result.names, ["01.psd", "02.psd", "03.psd", "04.psd"]);
    }
    const names = await page.evaluate(async () => {
      const { app, ops, host } = TypeRPhotoshop;
      const files = [];
      for (const doc of app.docs) files.push(new File([await TypeRPSD.write(doc)], doc.name));
      ops.closeAll();
      TypeRApp.setPages(files);
      const slot = name => {
        const { ref, doc } = TypeRApp.chapter().pages.find(p => p.name === name + ".psd");
        return { name: ref.file.name, page: ref, doc };
      };
      for (const file of files) {
        const opened = JSON.parse(await host.openFile("web-file://" + file.name));
        if (!opened.ok) throw Error(opened.error);
      }
      for (const [a, b, side, dx, dy] of [["01","02","right"], ["01-02","03","bottom"], ["01-02-03","04","corner",100,140]]) {
        if (!await testJoin({ onto: slot(a), moved: slot(b), side, dx, dy })) throw Error("Chapter join failed");
      }
      ops.newText(150, 210, "A");
      await testSeparate(slot("01-02-03-04"));
      ops.closeDoc(slot("01-02-03").doc);
      return TypeRApp.chapter().pages.map(p => p.ref.file.size ? p.name : "empty");
    });
    assert.deepEqual(names, ["01.psd", "02.psd", "03.psd", "04.psd"]);
    console.log("OK Flow corner joins, PSD round trip, chapter, separation after editing and nested undo");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
