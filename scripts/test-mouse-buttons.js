// The mouse's side buttons as shortcuts, the panel's (TypeR's settings) and the app's own, with real
// presses in Chrome: over the page, over the panel, and while the script has the focus.
const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");

async function main() {
  process.env.PORT = "0";
  const storage = {
    "typer.web.storage": JSON.stringify({ notFirstTime: false, whatsNewSeen: "3.0", checkUpdates: false, shortcut: { togglePasteOnClick: ["MOUSE5"], toggleMultiBubble: ["SHIFT", "MOUSE4"] } }),
  };
  const { browser, server, page } = await boot({ temporary: true, storage });
  try {
    page.setDefaultTimeout(5000);
    const cdp = await browser.newCDPSession(page);
    const press = async ([x, y], button, modifiers = 0) => {
      const buttons = button === "back" ? 8 : 16;
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, buttons, modifiers, clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, buttons: 0, modifiers, clickCount: 1 });
      // The panel's shortcuts wait for the end of the last one's delay
      await page.waitForTimeout(700);
    };
    const panel = page.frames().find((frame) => frame.url().includes("/panel/"));
    const mode = (id) => panel.locator(`[data-tour="mode-${id}"]`).getAttribute("aria-pressed");
    await page.evaluate(() => {
      TypeRPhotoshop.ops.newDocument({ name: "a.psd", width: 800, height: 600, resolution: 72, background: "#ffffff" });
    });
    const middle = async (locator) => {
      const box = await locator.boundingBox();
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const stage = await middle(page.locator("#stage"));
    const field = panel.locator("textarea.text-area").first();
    const script = await middle(field);
    const url = page.url();

    // Every tool that takes the pointer on the page lets the side buttons through
    let on = false;
    for (const tool of ["move", "marquee", "brush", "text", "hand"]) {
      await page.evaluate((id) => { TypeRApp.setTool(id); document.getElementById("stage").focus(); }, tool);
      const layers = await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.length);
      await press(stage, "forward");
      on = !on;
      assert.equal(await mode("pasteOnClick"), String(on), `Mouse 5 over the page, ${tool} tool`);
      assert.equal(await page.evaluate(() => TypeRPhotoshop.app.doc.state.layers.length), layers, `The ${tool} tool does nothing of a side button`);
    }
    await page.evaluate(() => TypeRApp.setTool("move"));

    await field.focus();
    await press(stage, "forward");
    on = !on;
    assert.equal(await mode("pasteOnClick"), String(on), "Mouse 5 while the script has the focus");
    await press(script, "forward");
    on = !on;
    assert.equal(await mode("pasteOnClick"), String(on), "Mouse 5 over the panel");

    await press(stage, "back", 8);
    assert.equal(await mode("multiBubble"), "true", "Shift+Mouse 4");

    // Some mice send the browser's Back and Forward keys instead
    await page.evaluate(() => document.getElementById("stage").focus());
    await page.evaluate(() => document.getElementById("stage").dispatchEvent(new KeyboardEvent("keydown", { key: "BrowserForward", code: "BrowserForward", bubbles: true, cancelable: true })));
    await page.waitForTimeout(700);
    // Multi-bubble had turned it off
    assert.equal(await mode("pasteOnClick"), "true", "The browser's Forward key");
    assert.equal(page.url(), url);
    console.log("Side buttons as shortcuts of TypeR's panel OK");
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
