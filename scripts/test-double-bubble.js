// Click paste in double bubbles: one Magic Wand click, one line in each part. Run with
// desktop's Playwright and CHROME as in test-panel-edits.
const assert = require("node:assert/strict");

// Outlines of bubbles; the last one is single, a shout whose spikes face each other
const BUBBLES = {
  "staggered boxes": { split: true, click: [150, 180], points: [[100, 120], [210, 120], [210, 100], [300, 100], [300, 300], [210, 300], [210, 320], [100, 320]] },
  "two lobes under the frame": { split: true, click: [161, 230], points: [[78, 69], [69, 93], [61, 136], [60, 195], [62, 210], [69, 239], [79, 262], [93, 280], [118, 298], [148, 307], [163, 308], [174, 305], [178, 320], [180, 301], [186, 301], [205, 288], [225, 269], [237, 253], [249, 228], [257, 193], [265, 209], [275, 219], [291, 229], [314, 236], [330, 237], [354, 232], [367, 226], [380, 214], [380, 60], [90, 60], [83, 61]] },
  "a tall shout": { split: false, click: [125, 105], points: [[56, 46], [134, 65], [135, 54], [165, 63], [203, 56], [207, 62], [255, 43], [255, 128], [248, 219], [256, 217], [251, 248], [311, 245], [249, 267], [252, 334], [245, 335], [259, 400], [236, 398], [236, 406], [165, 405], [150, 411], [149, 405], [72, 409], [57, 414], [64, 361], [60, 357], [67, 296], [61, 195], [66, 196]] },
};

// Without a style, TypeR pastes the classic way
const style = { id: "dialogue", name: "Dialogue", folder: null, prefixes: [], prefixColor: "#28fa9c", stroke: null, textProps: {
  layerText: {
    antiAlias: "antiAliasSharp",
    orientation: "horizontal",
    textGridding: "none",
    textStyleRange: [{ from: 0, to: 100, textStyle: { fontPostScriptName: "Tahoma", fontName: "Tahoma", fontStyleName: "Regular", size: 24, autoLeading: true, color: { red: 0, green: 0, blue: 0 } } }],
    paragraphStyleRange: [{ from: 0, to: 100, paragraphStyle: { align: "center" } }],
  },
  typeUnit: "pixelsUnit",
} };
const PANEL = JSON.stringify({ notFirstTime: true, whatsNewSeen: "3.0", checkUpdates: false, showTips: false, text: ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN"].join("\n"), smartPaste: true, pasteOnClick: true, currentLineIndex: 0, styles: [style], currentStyleId: "dialogue" });

const openBubble = async ({ points }) => {
  const canvas = document.createElement("canvas");
  canvas.width = 1000;
  canvas.height = 1300;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#777";
  ctx.fillRect(0, 0, 1000, 1300);
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x * 2, y * 2));
  ctx.closePath();
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "#000";
  ctx.stroke();
  const blob = await new Promise((done) => canvas.toBlob(done));
  await TypeRPhotoshop.ops.openBlob(new File([blob], "page.png"), "page.png");
};

// `page` is Playwright's, or the Rust app's driver (desktop/rust/tests/double-bubble.test.cjs)
async function checkBubbles(page) {
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  await page.waitForFunction(() => Array.from(document.querySelectorAll("iframe")).some((f) => f.contentWindow.cep?.fs));
  const seen = {};
  for (const [name, bubble] of Object.entries(BUBBLES)) {
    await page.evaluate(openBubble, bubble);
    await sleep(700);
    await page.evaluate(([x, y]) => { TypeRPhotoshop.ops.wandAt(x * 2, y * 2, "new"); }, bubble.click);
    await page.waitForFunction(() => TypeRPhotoshop.app.doc.state.layers.some((l) => l.kind === "text"));
    await sleep(1500);
    seen[name] = await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.filter((l) => l.kind === "text").length);
  }
  for (const [name, bubble] of Object.entries(BUBBLES)) assert.equal(seen[name], bubble.split ? 2 : 1, name);
}

async function main() {
  process.env.PORT = "0";
  const { boot } = require("./whats-new-demos/harness");
  const { browser, server, page } = await boot({ temporary: true, storage: { "typer.web.storage": PANEL } });
  try {
    await checkBubbles(page);
    console.log("One click fills both parts of a double bubble, and one line goes in a single one");
  } finally {
    await browser.close();
    server.close();
  }
}

module.exports = { PANEL, checkBubbles };
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
