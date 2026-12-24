const assert = require("node:assert/strict");
const { boot } = require("./whats-new-demos/harness");
process.env.PORT ||= "0";

async function check(options, test) {
  const { browser, server, page } = await boot({ ...options, profile: "settings-" + Date.now(), dpr: 1 });
  try {
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const modal = page.locator("dialog.modal--settings[open]");
    await test(page, modal, modal.locator(".settings__search input"));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}

async function desktop(page, modal, field) {
  const global = page.locator(".search .font-menu__search");
  const press = key => page.keyboard.press(key);
  const found = modal.locator(".is-found");
  const active = locator => locator.evaluate(el => el.contains(document.activeElement));
  await press("Control+f");
  await global.fill("reglages cesure");
  assert.match(await page.locator(".search .is-active").innerText(), /Césure.*\s+Paramètres › Général/);
  await press("Enter");
  await found.waitFor();
  assert.ok(await active(found));
  assert.ok(await found.evaluate(el => {
    const row = el.getBoundingClientRect(), pane = el.closest(".settings__pane").getBoundingClientRect();
    return row.top >= pane.top && row.bottom <= pane.bottom;
  }));
  const toggle = found.locator("input");
  const before = await toggle.isChecked();
  await press("Space");
  await press("Meta+f");
  assert.ok(await active(field));
  await field.fill("zzzxxyyy");
  await modal.locator(".font-menu__empty").waitFor();
  await press("Enter");
  await press("Escape");
  assert.equal(await field.inputValue(), "");
  assert.equal(await modal.isVisible(), true);
  await field.fill("vitesse");
  await press("ArrowDown");
  const target = await modal.locator(".search__item.is-active .search__name").innerText();
  await press("Enter");
  assert.equal(await found.locator(".set__label").innerText(), target);
  await field.fill("appearance theme");
  await modal.locator(".search__item").first().click();
  assert.ok(await active(modal.locator(".themes__card.is-on")));
  await field.fill("API keys");
  await press("Enter");
  assert.ok(await active(modal.locator(".gensettings__key input").first()));
  await field.fill("text removal prompt");
  await press("Enter");
  assert.ok(await active(modal.locator(".gensettings__advanced[open] textarea")));
  await field.fill("quality");
  await press("Enter");
  assert.match(await modal.locator(".settings__trail").innerText(), /fal.ai.*Ideogram/);
  await found.locator("select").selectOption("fal");
  await found.locator("select").selectOption("ideogram/v4.5/edit");
  assert.match(await found.innerText(), /Qualité/);
  await field.fill("space between pages");
  await press("Enter");
  assert.match(await modal.locator(".settings__trail").innerText(), /Flow/);
  const flow = modal.getByRole("radio").filter({ hasText: "Flow" });
  assert.equal(await flow.getAttribute("aria-checked"), "false");
  await flow.click();
  assert.match(await found.innerText(), /Espace entre les pages/);
  await field.fill("hyphenate");
  await press("Enter");
  assert.equal(await toggle.isChecked(), !before, "navigation keeps unsaved changes");
  await press("Escape");
  await modal.waitFor({ state: "hidden" });
  await press("Control+k");
  await field.waitFor();
  assert.ok(await active(field));
  await field.fill("césure");
  await press("Enter");
  assert.equal(await toggle.isChecked(), before, "cancel still discards changes");
  await press("Escape");
  await press("Meta+f");
  await global.fill("zoom");
  assert.match(await page.locator(".search .is-active .search__place").innerText(), /Outils/);
  await global.fill("reglages");
  assert.equal(await page.locator(".search .is-active .search__name").innerText(), "Paramètres…");
  await press("Escape");

  // The panel's settings dialog hasn't been loaded yet, and last opened on another tab.
  const panel = page.frameLocator("#panel-frame");
  const flash = panel.locator(".settings-search-flash");
  const closePanel = async () => {
    await press("Escape");
    await panel.locator("body:not(.typer-modal-open)").waitFor({ state: "attached" });
  };
  await press("Control+f");
  await global.fill("collage");
  const result = page.locator(".search .is-active");
  assert.equal(await result.locator(".search__name").innerText(), "Collage intelligent");
  assert.equal(await result.locator(".search__place").innerText(), "Réglages de TypeR › Insertion");
  await global.fill("smart paste");
  assert.equal(await result.locator(".search__name").innerText(), "Collage intelligent");
  await global.fill("collage");
  await press("Enter");
  assert.match(await flash.innerText(), /Collage intelligent/);
  assert.equal(await flash.locator("input").isChecked(), false);
  assert.equal(await panel.locator(".settings-search input").inputValue(), "");
  await press("Control+f");
  assert.ok(await active(panel.locator(".settings-search input")));
  await closePanel();

  // A nested option reveals its parent when off, without turning it on.
  await press("Meta+f");
  await global.fill("taille minimale du texte");
  await result.click();
  assert.match(await flash.innerText(), /Collage intelligent/);
  assert.equal(await flash.locator("input").isChecked(), false);
  await closePanel();

  await press("Control+k");
  await field.fill("typer markdown");
  await modal.locator(".search__item.is-active").click();
  await modal.waitFor({ state: "hidden" });
  assert.match(await flash.innerText(), /Interpréter le markdown/);
  await closePanel();

  // On desktop, availability comes from the bridge and an off switch is still searchable.
  await page.evaluate(() => {
    window.TypeRDesktop = { autoUpdates: { get: async () => false }, discord: { available: async () => false } };
  });
  await press("Control+f");
  await global.fill("automatic updates");
  await page.locator(".search .is-active").click();
  assert.equal(await found.locator("input").isChecked(), false);
  await field.fill("Discord");
  await modal.locator(".font-menu__empty").waitFor();
}

async function phone(page, modal, field) {
  await page.evaluate(() => { TypeRApp.showSettings(); });
  await field.waitFor();
  assert.equal(await field.evaluate(el => el === document.activeElement), false);
  await field.fill("wheel speed");
  await modal.locator(".font-menu__empty").waitFor();
  await field.fill("theme");
  await modal.locator(".search__item").first().tap();
  assert.equal(await modal.locator(".settings__nav select").inputValue(), "appearance");
  await field.fill("pixels");
  await modal.locator(".search__item").first().tap();
  assert.equal(await modal.locator(".settings__nav select").inputValue(), "general");
  assert.match(await modal.locator(".is-found").innerText(), /Type units/);
  assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
}

check({ lang: "fr", storage: { "typer.settingsTab": "data", "typer.web.storage": JSON.stringify({ smartPaste: false }) } }, desktop)
  .then(() => check({ touch: true, w: 390, h: 844 }, phone))
  .then(() => console.log("Settings search passed on desktop and phone."))
  .catch(error => { console.error(error); process.exitCode = 1; });
