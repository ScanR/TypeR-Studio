// The New Document window (File > New…), laid out as Photoshop's: sizes to pick on the left, by
// kind of work, and the details of the page on the right.
//
//   the sizes     the ones used last (with the picture on the clipboard and the page open), the
//                 ones saved, then manga, webtoon, comics, print and web. A click fills the
//                 details, a double-click creates.
//   the keyboard  Enter creates; the arrows go from size to size, Page Up and Page Down from
//                 category to category; X turns the page round, as with the Crop tool; Delete
//                 takes a saved or recent size away
//   kept          the sizes used and saved, and the last background, in typer.web.newDocument

(function () {
  "use strict";

  const STORE = "typer.web.newDocument";
  const MAX_RECENT = 12;
  const MAX_SAVED = 60;
  // Photoshop's own limit for a PSD
  const MAX_SIDE = 30000;
  // Pixels any device can hold, iPhones included
  const EVERYWHERE = 16e6;
  const UNITS = { px: { label: "Pixels" }, mm: { label: "Millimeters", perInch: 25.4, digits: 2 }, cm: { label: "Centimeters", perInch: 2.54, digits: 3 }, in: { label: "Inches", perInch: 1, digits: 4 } };
  const FALLBACK = { name: "Page", width: 2000, height: 2800, unit: "px", resolution: 300 };

  const sizes = (unit, resolution, list) => list.map(([name, width, height]) => ({ name, width, height, unit, resolution }));
  const CATEGORIES = [
    { id: "manga", label: "Manga", items: [FALLBACK]
      .concat(sizes("px", 300, [["Small page", 1400, 2000], ["Large page", 2800, 4000], ["Double page", 4000, 2800]]))
      .concat(sizes("mm", 300, [["Tankōbon", 112, 174], ["B6", 128, 182], ["A5", 148, 210], ["Magazine", 182, 257], ["Manuscript", 257, 364]])) },
    { id: "webtoon", label: "Webtoon", items: sizes("px", 72, [["Slice", 800, 1280], ["Slice", 1600, 2560], ["Strip", 690, 10000], ["Strip", 720, 10000], ["Strip", 800, 10000], ["Strip", 1080, 10000], ["Strip", 1600, 10000]]) },
    { id: "comics", label: "Comics", items: sizes("in", 300, [["US comic", 6.625, 10.25], ["US comic with bleed", 6.875, 10.5], ["Graphic novel", 6, 9], ["Original art", 11, 17]])
      .concat(sizes("mm", 300, [["Album", 240, 320]])) },
    { id: "print", label: "Print", items: sizes("mm", 300, [["A3", 297, 420], ["A4", 210, 297], ["A5", 148, 210], ["A6", 105, 148], ["B4 (JIS)", 257, 364], ["B5 (JIS)", 182, 257]])
      .concat(sizes("in", 300, [["US Letter", 8.5, 11], ["US Legal", 8.5, 14], ["Tabloid", 11, 17]])) },
    { id: "web", label: "Web", items: sizes("px", 72, [["Square", 1080, 1080], ["Portrait", 1080, 1350], ["Story", 1080, 1920], ["Thumbnail", 1280, 720], ["Full HD", 1920, 1080], ["4K UHD", 3840, 2160]]) },
  ];

  const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
  const ICONS = {
    keep: svg('<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/><path d="M12 7v6M15 10H9"/>'),
    portrait: svg('<path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z"/><path d="M14 3v4h4"/>'),
    landscape: svg('<path d="M17 6H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-7z"/><path d="M17 6v4h4"/>'),
    swap: svg('<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>'),
    remove: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  };

  const make = (tag, className, parent, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  };
  const isHex = (value) => /^#[0-9a-f]{6}$/i.test(value);

  /* ------------------------------ what is kept ------------------------------ */

  const readBackground = (value) => (value && ["white", "black", "background", "transparent", "custom"].includes(value.kind) ? { kind: value.kind, color: isHex(value.color) ? value.color : "#ffffff" } : null);
  const readSize = (value) => {
    if (!value || !UNITS[value.unit] || ![value.width, value.height, value.resolution].every((number) => Number.isFinite(number) && number > 0)) return null;
    const { width, height, unit, resolution } = value;
    return { name: typeof value.name === "string" ? value.name.slice(0, 120) : "", width, height, unit, resolution, background: readBackground(value.background) };
  };
  const readStore = () => {
    let kept = null;
    try {
      kept = JSON.parse(window.localStorage.getItem(STORE));
    } catch (error) {
      // Unreadable: as on the first day
    }
    const list = (value, max) => (Array.isArray(value) ? value.map(readSize).filter(Boolean).slice(0, max) : []);
    return { recent: list(kept && kept.recent, MAX_RECENT), saved: list(kept && kept.saved, MAX_SAVED) };
  };
  const writeStore = (store) => {
    try {
      window.localStorage.setItem(STORE, JSON.stringify(store));
      return true;
    } catch (error) {
      console.warn("TypeR web: could not keep the document sizes", error);
      return false;
    }
  };

  /* -------------------------------- the sizes ------------------------------- */

  const toPixels = (value, unit, resolution) => Math.round(unit === "px" ? value : (value / UNITS[unit].perInch) * resolution);
  const fromPixels = (pixels, unit, resolution) => (unit === "px" ? Math.round(pixels) : Number(((pixels / resolution) * UNITS[unit].perInch).toFixed(UNITS[unit].digits)));
  const sameSize = (a, b) => a.width === b.width && a.height === b.height && a.unit === b.unit && (!a.resolution || !b.resolution || a.resolution === b.resolution);

  // The page at its proportions, a corner folded and the crop marks of Photoshop's. A long strip
  // stays wide enough to be seen.
  const pagePicture = (width, height) => {
    const scale = 40 / Math.max(width, height);
    const w = Math.max(12, width * scale);
    const h = Math.max(12, height * scale);
    const x = (64 - w) / 2 + 3;
    const y = (56 - h) / 2 + 3;
    const fold = Math.min(10, w / 2.5, h / 2.5);
    const at = (number) => number.toFixed(1);
    return `<svg viewBox="0 0 64 60" aria-hidden="true"><path d="M${at(x)} ${at(y - 7)}V${at(y + h)}H${at(x + w)}V${at(y + fold)}L${at(x + w - fold)} ${at(y)}H${at(x - 7)}M${at(x + w - fold)} ${at(y)}V${at(y + fold)}H${at(x + w)}"/></svg>`;
  };

  /* -------------------------------- the window ------------------------------ */

  // Resolves with { name, width, height, resolution, background } in pixels, or null.
  //   clipboard  a promise of the size of the picture on the clipboard, or null
  //   problem    (width, height, over) => why a page of this size can't be made, or ""; `over`:
  //              past what a PSD holds, whatever the device
  const ask = async ({ clipboard, problem }) => {
    const { app } = window.TypeRPhotoshop;
    const A = window.TypeRApp;
    const { T } = A;
    const touch = Boolean(window.TypeRShell && window.TypeRShell.touch);
    const lang = (window.TYPER_I18N && window.TYPER_I18N.lang) || undefined;
    const numberFormat = new Intl.NumberFormat(lang, { maximumFractionDigits: 3, useGrouping: false });
    const said = (number) => numberFormat.format(number);
    // "Resolution (ppi)": the unit is written in the translation
    const [, resolutionLabel, ppi] = /^(.*\S)\s*[(（]([^()（）]+)[)）]$/.exec(T("Resolution (ppi)")) || [null, T("Resolution"), "ppi"];
    const byte = (value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
    const backgroundColor = app.bg ? `#${byte(app.bg.r)}${byte(app.bg.g)}${byte(app.bg.b)}` : "#ffffff";

    const store = readStore();
    const last = store.recent[0] || FALLBACK;
    const state = { width: last.width, height: last.height, unit: last.unit, resolution: last.resolution, background: last.background || { kind: "white", color: "#ffffff" } };
    // Something was chosen by hand: the clipboard, read a little later, changes nothing any more
    let touched = false;
    let picture = null;
    let chosen = last;
    let tab = store.recent.length ? "recent" : "manga";

    const root = make("div", "newdoc");
    const tabs = make("div", "newdoc__tabs", root);
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", T("Presets"));
    const grid = make("div", "newdoc__grid", root);
    grid.setAttribute("role", "radiogroup");
    const side = make("div", "newdoc__side", root);

    /* the details */

    const field = (parent, text, control, className) => {
      const label = make("label", `newdoc__field${className ? ` ${className}` : ""}`, parent);
      make("span", "", label, text);
      // Its name alone: the label also holds the choices of a list
      control.setAttribute("aria-label", text);
      label.appendChild(control);
      return control;
    };
    const numberField = (text, parent, className) => {
      const input = make("input");
      input.type = "number";
      input.min = 0;
      input.step = "any";
      return field(parent, text, input, className);
    };
    const iconButton = (icon, title, parent) => {
      const button = make("button", "newdoc__icon", parent);
      button.type = "button";
      button.innerHTML = ICONS[icon];
      button.title = title;
      button.setAttribute("aria-label", title);
      return button;
    };

    const nameRow = make("div", "newdoc__row newdoc__row--name", side);
    const name = field(nameRow, T("Name"), make("input"));
    name.type = "text";
    name.value = T("Untitled");
    name.spellcheck = false;
    const keep = iconButton("keep", T("Save Preset"), nameRow);
    keep.setAttribute("aria-expanded", "false");

    const keepRow = make("div", "newdoc__row newdoc__row--keep", side);
    keepRow.hidden = true;
    const keepName = field(keepRow, T("Preset name"), make("input"));
    keepName.type = "text";
    keepName.maxLength = 120;
    const keepButton = make("button", "btn", keepRow, T("Save"));
    keepButton.type = "button";

    // The width and the height, tied by a bracket whose arrows swap them
    const pair = make("div", "newdoc__pair", side);
    const widthRow = make("div", "newdoc__row", pair);
    const width = numberField(T("Width"), widthRow);
    const unit = make("select");
    Object.keys(UNITS).forEach((id) => {
      const option = make("option", "", unit, T(UNITS[id].label));
      option.value = id;
    });
    field(widthRow, T("Unit"), unit);

    const heightRow = make("div", "newdoc__row", pair);
    const height = numberField(T("Height"), heightRow);
    const orientation = make("div", "newdoc__field", heightRow);
    make("span", "", orientation, T("Orientation"));
    const ways = make("div", "newdoc__ways", orientation);
    ways.setAttribute("role", "group");
    ways.setAttribute("aria-label", T("Orientation"));
    const portrait = iconButton("portrait", `${T("Portrait")} (X)`, ways);
    const landscape = iconButton("landscape", `${T("Landscape")} (X)`, ways);

    const swap = iconButton("swap", `${T("Swap width and height")} (X)`, pair);
    swap.classList.add("newdoc__swap");

    const resolution = numberField(resolutionLabel, side, "newdoc__field--unit");
    resolution.setAttribute("aria-label", T("Resolution (ppi)"));
    make("span", "newdoc__unit", resolution.parentNode, ppi).setAttribute("aria-hidden", "true");

    const fillRow = make("div", "newdoc__row newdoc__row--fill", side);
    const background = make("select");
    [["white", T("White")], ["black", T("Black")], ["background", T("Background colour")], ["transparent", T("Transparent")], ["custom", T("Custom…")]].forEach(([value, text]) => {
      const option = make("option", "", background, text);
      option.value = value;
    });
    field(fillRow, T("Background"), background);
    // The Color Picker opens from it, as from every colour of the app
    const color = make("input", "newdoc__color", fillRow);
    color.type = "color";
    color.title = T("Background colour");
    color.setAttribute("aria-label", color.title);

    const summary = make("p", "newdoc__summary", side);
    summary.setAttribute("role", "status");

    const pixels = () => ({ width: toPixels(state.width, state.unit, state.resolution), height: toPixels(state.height, state.unit, state.resolution) });
    const colorOf = ({ kind, color: custom }) => (kind === "white" ? "#ffffff" : kind === "black" ? "#000000" : kind === "background" ? backgroundColor : kind === "custom" ? custom : "");
    let create = null;

    const showBackground = () => {
      background.value = state.background.kind;
      color.value = colorOf(state.background) || "#ffffff";
      color.classList.toggle("is-transparent", state.background.kind === "transparent");
    };
    // What the page measures in the other unit, or why it can't be made
    let checking = 0;
    const showSummary = (settled) => {
      const size = pixels();
      const valid = size.width >= 1 && size.height >= 1 && state.resolution > 0;
      const over = size.width > MAX_SIDE || size.height > MAX_SIDE;
      const large = valid && !over && (size.width * size.height > EVERYWHERE || Math.max(size.width, size.height) > 8192);
      clearTimeout(checking);
      // Trying a large page takes its memory: once the number is typed, not at each figure
      if (large && settled !== true) checking = setTimeout(() => root.isConnected && showSummary(true), 250);
      const wrong = !valid || (large && settled !== true) ? "" : over || large ? problem(size.width, size.height, over) : "";
      const other = lang === undefined || !/^en/.test(lang) ? "cm" : "in";
      const real = (side_) => said(Number(((side_ / state.resolution) * UNITS[other].perInch).toFixed(1)));
      const text = wrong || (!valid ? "" : state.unit === "px" ? `${real(size.width)} × ${real(size.height)} ${other}` : `${size.width} × ${size.height} ${T("px")}`);
      // Isolated, the sizes read width first in Arabic too, on the side the text starts
      summary.textContent = !wrong && text ? `\u2066${text}\u2069` : text;
      summary.classList.toggle("is-wrong", Boolean(wrong));
      if (create) create.disabled = !valid || Boolean(wrong);
      keep.disabled = keepButton.disabled = !valid || Boolean(wrong);
      portrait.setAttribute("aria-pressed", String(valid && size.height > size.width));
      landscape.setAttribute("aria-pressed", String(valid && size.width > size.height));
    };
    const showDetails = () => {
      // The field being typed in keeps what is typed
      [[width, state.width], [height, state.height], [resolution, state.resolution]].forEach(([input, value]) => {
        if (Number(input.value) !== value || input.value === "") input.value = value || "";
      });
      unit.value = state.unit;
      showBackground();
      showSummary();
    };

    /* the sizes */

    const itemsOf = (id) => {
      if (id === "saved") return store.saved;
      if (id !== "recent") return CATEGORIES.find((category) => category.id === id).items;
      const doc = app.doc;
      const list = store.recent.slice();
      if (doc) list.unshift(openPage);
      if (picture) list.unshift(picture);
      return list;
    };
    const openPage = app.doc ? { name: "Current page", width: app.doc.width, height: app.doc.height, unit: "px", resolution: app.doc.resolution || 72, fixed: true } : null;
    let cardNodes = [];
    let shown = [];

    // The size chosen stays so while the details are its own
    const showChosen = () => {
      if (chosen && !sameSize(chosen, state)) chosen = null;
      if (!chosen) chosen = shown.find((item) => sameSize(item, state)) || null;
      const at = shown.indexOf(chosen);
      const focusAt = Math.max(0, at);
      cardNodes.forEach((card, index) => {
        const checked = String(index === at);
        if (card.getAttribute("aria-checked") !== checked) card.setAttribute("aria-checked", checked);
        const tabIndex = index === focusAt ? 0 : -1;
        if (card.tabIndex !== tabIndex) card.tabIndex = tabIndex;
      });
    };
    const choose = (item) => {
      touched = true;
      take(item);
    };
    const take = (item) => {
      chosen = item;
      Object.assign(state, { width: item.width, height: item.height, unit: item.unit });
      if (item.resolution) state.resolution = item.resolution;
      if (item.background) state.background = Object.assign({}, item.background);
      showDetails();
      showChosen();
    };
    const removeItem = (item) => {
      const list = tab === "saved" ? store.saved : store.recent;
      const at = list.indexOf(item);
      if (at < 0) return;
      const place = shown.indexOf(item);
      list.splice(at, 1);
      writeStore(store);
      if (chosen === item) chosen = null;
      if (tab === "recent" && !itemsOf("recent").length) tab = "manga";
      render();
      // The keyboard stays in the window
      (cardNodes[Math.min(place, cardNodes.length - 1)] || tabs.querySelector('[aria-selected="true"]')).focus();
    };
    const renderGrid = () => {
      const focused = grid.contains(document.activeElement);
      shown = itemsOf(tab);
      cardNodes = [];
      const fragment = document.createDocumentFragment();
      if (!shown.length) make("p", "newdoc__empty", fragment, T("Save a size you use often with the button beside the name: it will be here."));
      shown.forEach((item) => {
        const cell = make("div", "newdoc__cell", fragment);
        const card = make("button", "newdoc__card", cell);
        card.type = "button";
        card.setAttribute("role", "radio");
        card.innerHTML = pagePicture(item.width, item.height);
        const label = tab === "saved" ? item.name : T(item.name || "Custom");
        make("b", "", card, label);
        // The width first, in Arabic too
        make("span", "", card, `${said(item.width)} × ${said(item.height)} ${item.unit === "px" ? T("px") : item.unit}`).dir = "ltr";
        if (item.resolution) make("span", "", card, `${said(item.resolution)} ${ppi}`).dir = "ltr";
        card.title = label;
        card.addEventListener("click", () => choose(item));
        card.addEventListener("dblclick", () => {
          choose(item);
          if (create) create.click();
        });
        cardNodes.push(card);
        if (item.fixed || (tab !== "saved" && tab !== "recent")) return;
        const remove = iconButton("remove", tab === "saved" ? T("Delete Preset") : T("Remove"), cell);
        remove.classList.add("newdoc__remove");
        remove.tabIndex = -1;
        remove.addEventListener("click", () => removeItem(item));
      });
      grid.replaceChildren(fragment);
      showChosen();
      if (focused) (cardNodes.find((card) => card.tabIndex === 0) || grid).focus();
    };
    const tabList = () => [{ id: "recent", label: "Recent" }, { id: "saved", label: "Saved Presets" }].concat(CATEGORIES).filter(({ id }) => id !== "recent" || itemsOf(id).length);
    const render = () => {
      const focused = tabs.contains(document.activeElement);
      const list = tabList();
      if (tabs.childElementCount !== list.length) {
        const fragment = document.createDocumentFragment();
        list.forEach(({ id, label }) => {
          const button = make("button", "newdoc__tab", fragment, T(label));
          button.type = "button";
          button.setAttribute("role", "tab");
          button.dataset.tab = id;
          if (!touch) button.title = `${T(label)} (${T("Page Up")} / ${T("Page Down")})`;
          button.addEventListener("click", () => openTab(id));
        });
        tabs.replaceChildren(fragment);
      }
      let current = null;
      for (const button of tabs.children) {
        const active = button.dataset.tab === tab;
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
        if (active) current = button;
      }
      grid.setAttribute("aria-label", current.textContent);
      if (focused) current.focus();
      if (current.isConnected && current.scrollIntoView) current.scrollIntoView({ block: "nearest", inline: "nearest" });
      grid.scrollTop = 0;
      renderGrid();
    };
    const openTab = (id) => {
      tab = id;
      render();
    };
    const stepTab = (by) => {
      const ids = tabList().map(({ id }) => id);
      openTab(ids[(ids.indexOf(tab) + by + ids.length) % ids.length]);
    };

    /* the gestures */

    const typed = () => {
      touched = true;
      showSummary();
      showChosen();
    };
    [["width", width], ["height", height], ["resolution", resolution]].forEach(([key, input]) => input.addEventListener("input", () => {
      state[key] = Number(input.value) || 0;
      typed();
    }));
    unit.addEventListener("change", () => {
      const size = pixels();
      state.unit = unit.value;
      if (state.resolution > 0) {
        state.width = fromPixels(size.width, state.unit, state.resolution);
        state.height = fromPixels(size.height, state.unit, state.resolution);
      }
      touched = true;
      showDetails();
      showChosen();
    });
    const turn = () => {
      [state.width, state.height] = [state.height, state.width];
      touched = true;
      showDetails();
      showChosen();
    };
    swap.addEventListener("click", turn);
    [portrait, landscape].forEach((button) => button.addEventListener("click", () => {
      if (state.width !== state.height && button.getAttribute("aria-pressed") !== "true") turn();
    }));

    // The Color Picker tries its colours as it goes and, cancelled, gives back the one it opened
    // on: the choice made before comes back with it, Transparent too
    let before = null;
    const colorKind = (value) => (value === "#ffffff" ? "white" : value === "#000000" ? "black" : "custom");
    color.addEventListener("click", () => {
      before = { color: color.value, background: state.background };
    }, true);
    color.addEventListener("input", () => {
      touched = true;
      state.background = before && before.color === color.value ? before.background : { kind: colorKind(color.value), color: color.value };
      showBackground();
    });
    color.addEventListener("change", () => {
      if (state.background.kind === "transparent" || colorOf(state.background) !== color.value) state.background = { kind: colorKind(color.value), color: color.value };
      before = null;
      showBackground();
    });
    background.addEventListener("change", () => {
      touched = true;
      if (background.value === "custom") {
        color.click();
        // Until a colour is picked, the choice made before stays
        showBackground();
        return;
      }
      state.background = { kind: background.value, color: state.background.color };
      showBackground();
    });

    const showKeep = (open) => {
      keepRow.hidden = !open;
      keep.setAttribute("aria-expanded", String(open));
      if (!open) {
        keep.focus();
        return;
      }
      const own = name.value.trim();
      keepName.value = own && own !== T("Untitled") ? own : `${said(state.width)} × ${said(state.height)} ${state.unit === "px" ? T("px") : state.unit}`;
      keepName.focus();
      keepName.select();
    };
    keep.addEventListener("click", () => showKeep(keepRow.hidden));
    const savePreset = () => {
      const label = keepName.value.trim();
      if (!label || keepButton.disabled) {
        keepName.focus();
        return;
      }
      const item = readSize(Object.assign({}, state, { name: label }));
      // One of the same name is replaced, as a file is
      store.saved = [item].concat(store.saved.filter((other) => other.name !== label)).slice(0, MAX_SAVED);
      if (!writeStore(store)) A.toast(T("The preset could not be kept: the browser's storage is full."), true);
      chosen = item;
      touched = true;
      showKeep(false);
      openTab("saved");
    };
    keepButton.addEventListener("click", savePreset);

    const rtl = () => getComputedStyle(root).direction === "rtl";
    const rowSize = () => {
      const top = cardNodes[0].getBoundingClientRect().top;
      let count = 1;
      while (count < cardNodes.length && Math.abs(cardNodes[count].getBoundingClientRect().top - top) < 2) count += 1;
      return count;
    };
    grid.addEventListener("keydown", (event) => {
      const at = cardNodes.indexOf(event.target);
      if (at < 0 || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (!shown[at].fixed && (tab === "saved" || tab === "recent")) removeItem(shown[at]);
        return;
      }
      const step = event.key === "ArrowRight" ? (rtl() ? -1 : 1)
        : event.key === "ArrowLeft" ? (rtl() ? 1 : -1)
        : event.key === "ArrowDown" ? rowSize()
        : event.key === "ArrowUp" ? -rowSize()
        : event.key === "Home" ? -at
        : event.key === "End" ? cardNodes.length - 1 - at
        : undefined;
      if (step === undefined) return;
      event.preventDefault();
      const next = cardNodes[at + step];
      if (!next) return;
      choose(shown[at + step]);
      next.focus();
    });
    tabs.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        stepTab((event.key === "ArrowRight") === rtl() ? -1 : 1);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        const card = cardNodes.find((one) => one.tabIndex === 0);
        if (card) card.focus();
      }
    });

    /* shown */

    showDetails();
    render();
    const modal = document.getElementById("modal");
    const answer = A.dialog({
      title: T("New document"),
      ok: T("Create"),
      body: root,
      ready: () => modal.classList.add("modal--newdoc"),
      // Escape closes the name of the preset first
      keepOpen: () => {
        if (keepRow.hidden) return false;
        showKeep(false);
        return true;
      },
    });
    create = modal.querySelector(".modal__foot .btn--main");
    create.disabled = keep.disabled;
    modal.onkeydown = (event) => {
      const { target } = event;
      if (event.isComposing) return;
      if (event.key === "Enter") {
        if (target === keepName) {
          event.preventDefault();
          savePreset();
          return;
        }
        if (target === color || (target.tagName === "BUTTON" && !target.classList.contains("newdoc__card"))) return;
        event.preventDefault();
        create.click();
      } else if (event.key === "PageDown" || event.key === "PageUp") {
        event.preventDefault();
        stepTab(event.key === "PageDown" ? 1 : -1);
      } else if (event.key.toLowerCase() === "x" && !event.metaKey && !event.ctrlKey && !event.altKey && target.type !== "text") {
        event.preventDefault();
        turn();
      }
    };
    if (!touch) {
      name.focus();
      name.select();
    }
    // The window opens at once; the size arrives when the clipboard is read. New from it, as in
    // Photoshop, unless something was chosen meanwhile.
    clipboard.then((size) => {
      if (!size || !root.isConnected) return;
      picture = { name: "Clipboard", width: size.width, height: size.height, unit: "px", fixed: true };
      if (!touched) {
        tab = "recent";
        take(picture);
      }
      render();
    });

    const confirmed = await answer;
    clearTimeout(checking);
    if (!confirmed) return null;
    const used = readSize(Object.assign({}, state, { name: chosen && !chosen.fixed ? chosen.name : "" }));
    // Read again: another window may have saved a size meanwhile
    const kept = readStore();
    writeStore({ saved: kept.saved, recent: [used].concat(kept.recent.filter((item) => !sameSize(item, used))).slice(0, MAX_RECENT) });
    return Object.assign({ name: name.value.trim(), resolution: state.resolution, background: colorOf(state.background) }, pixels());
  };

  window.TypeRNewDocument = { ask };
})();
