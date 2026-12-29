// One archive backs all its pages. No member name is ever used as a path on disk.
(function () {
  "use strict";

  const { crc32, MAX_ENTRY, MAX_TOTAL, MAX_ENTRIES, zipEntries, writeArchive } = window.TypeRKit;
  const check = (ok) => { if (!ok) throw new Error("invalid or unsupported archive"); };
  const signature = [82, 97, 114, 33, 26, 7, 1, 0];

  // Check that the reader did not stop at an unreadable header. A partial list
  // would otherwise turn a save into a loss of unrelated files. Independent
  // RAR5 file blocks can be copied without changing their compression.
  const rarBlocks = (buffer) => {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const modern = bytes[6] === 1;
    check(signature.slice(0, modern ? 8 : 6).every((b, i) => b === bytes[i]) && (modern || bytes[6] === 0));
    let at = modern ? 8 : 7;
    const vint = () => {
      let n = 0;
      for (let scale = 1; scale <= 2 ** 49; scale *= 128) {
        const part = view.getUint8(at++);
        n += (part & 127) * scale;
        if (!(part & 128)) return n;
      }
      throw new Error("invalid RAR size");
    };
    const blocks = [];
    const comments = [];
    let solid = false;
    let ended = false;
    while (at < bytes.length) {
      const start = at;
      let end, member;
      if (modern) {
        at += 4;
        const size = vint();
        const headerEnd = at + size;
        check(headerEnd <= bytes.length && crc32(bytes.subarray(start + 4, headerEnd)) === view.getUint32(start, true));
        const type = vint();
        const flags = vint();
        check(!(flags & 24) && [1, 2, 3, 5].includes(type));
        if (flags & 1) vint();
        end = headerEnd + (flags & 2 ? vint() : 0);
        if (type === 1) {
          const options = vint();
          check(!(options & 0x13)); // No volumes or locked archives
          solid = Boolean(options & 4);
        }
        if (type === 3) {
          // Keep the archive comment. A quick-open index refers to old offsets
          // and must go. Refuse other services (streams, recovery data, ACLs)
          // rather than silently discarding them when rewriting the archive.
          const fileFlags = vint();
          vint(); // unpacked size
          vint(); // attributes
          if (fileFlags & 2) at += 4;
          if (fileFlags & 4) at += 4;
          vint(); // compression
          vint(); // host OS
          const length = vint();
          check(at + length <= headerEnd);
          const service = new TextDecoder().decode(bytes.subarray(at, at + length));
          if (service === "CMT") comments.push(new Blob([bytes.subarray(start, end)]));
          else check(service === "QO");
        }
        member = type === 2;
        ended = type === 5;
      } else {
        const type = view.getUint8(at + 2);
        const flags = view.getUint16(at + 3, true);
        const size = view.getUint16(at + 5, true);
        check(size >= 7 && (crc32(bytes.subarray(at + 2, at + size)) & 65535) === view.getUint16(at, true));
        member = type === 0x74;
        if (type === 0x73) check(!(flags & 0x85));
        if (member) check(!(flags & 0x107));
        end = at + size + (flags & 0x8000 ? view.getUint32(at + 7, true) : 0);
        ended = type === 0x7b;
      }
      check(end > start && end <= bytes.length);
      if (member) blocks.push(modern && !solid ? new Blob([bytes.subarray(start, end)]) : null);
      check(blocks.length <= MAX_ENTRIES);
      at = end;
      if (ended) break;
    }
    check(ended && at === bytes.length);
    return { blocks, comments };
  };

  const readRar = async (buffer) => {
    const { blocks, comments } = rarBlocks(buffer);
    const worker = new Worker("rar-worker.js");
    let timer;
    try {
      const entries = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("RAR read timeout")), 120000);
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.entries);
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage({ buffer, count: blocks.length, maxEntry: MAX_ENTRY, maxTotal: MAX_TOTAL }, [buffer]);
      });
      entries.forEach((entry, i) => { entry.block = blocks[i]; });
      return { entries, comments };
    } finally {
      clearTimeout(timer);
      worker.terminate();
    }
  };

  // RAR5 store method, per https://www.rarlab.com/technote.htm. Solid blocks
  // depend on earlier files, so they too need independent records on rewrite.
  const vint = (n) => {
    const out = [];
    while (n >= 128) {
      out.push((n & 127) | 128);
      n = Math.floor(n / 128);
    }
    return [...out, n];
  };
  const little = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24];
  const header = (fields) => {
    const data = new Uint8Array([...vint(fields.length), ...fields]);
    return new Uint8Array([...little(crc32(data)), ...data]);
  };
  const writeRar = async (entries, comments) => {
    const parts = [new Uint8Array(signature), header([1, 0, 0]), ...comments];
    for (const entry of entries) {
      if (!entry.block) {
        const { blob, dir, time } = entry;
        const name = new TextEncoder().encode(entry.name.replace(/\\/g, "/").replace(/\/$/, ""));
        const size = vint(blob.size);
        const checksum = crc32(new Uint8Array(await blob.arrayBuffer()));
        const fields = [2, 2, ...size, dir ? 7 : 6, ...size, dir ? 16 : 32, ...little(time), ...little(checksum), 0, 0, ...vint(name.length), ...name];
        entry.block = new Blob([header(fields), blob]);
      }
      parts.push(entry.block);
    }
    return new Blob([...parts, header([5, 0, 0])], { type: "application/vnd.rar" });
  };

  const mime = (name) => {
    const ext = name.split(".").pop().toLowerCase();
    return "image/" + ({ jpg: "jpeg", tif: "tiff", psd: "vnd.adobe.photoshop", psb: "vnd.adobe.photoshop" }[ext] || ext);
  };
  const key = (name) => name.replace(/\\/g, "/").normalize("NFC").toLowerCase();
  const open = async (file, handle, pageFiles, id = crypto.getRandomValues(new Uint32Array(4)).join("-")) => {
    check(file.size <= MAX_TOTAL);
    const rar = /\.rar$/i.test(file.name);
    let source = await window.TypeRDesktop?.chapterZip?.(file, handle, rar);
    if (!source) {
      if (file.metadataOnly) file = await handle.getFile();
      const buffer = await file.arrayBuffer();
      source = rar ? await readRar(buffer) : zipEntries(buffer, true);
    }
    const members = new Map();
    const pages = [];
    for (const entry of source.entries) {
      const path = entry.name.replace(/\\/g, "/");
      check(path && path.length <= 4096 && !/^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)|\0/i.test(path));
      check(!members.has(key(path)));
      members.set(key(path), entry);
      if (!entry.dir && pageFiles.test(path) && !/(^|\/)(__MACOSX\/|\._)/.test(path)) pages.push(entry);
    }
    const names = source.entries.map((entry) => entry.name);
    if (!pages.length || (!rar && names.some((name) => /\.(sut|clip)$/i.test(name)))) return { names };
    // Hide the enclosing folder, keep relative paths when subfolders have
    // identically named pages. The original member path always stays intact.
    const pathOf = (entry) => entry.name.replace(/\\/g, "/");
    const dirs = pathOf(pages[0]).split("/").slice(0, -1);
    while (dirs.length && !pages.every((entry) => pathOf(entry).startsWith(dirs.join("/") + "/"))) dirs.pop();
    const prefix = dirs.length ? dirs.join("/").length + 1 : 0;
    let stamp = file;
    let queue = Promise.resolve();
    const archive = {
      id, name: file.name,
      get stamp() { return stamp.size + ":" + stamp.lastModified; },
      target: handle?.createWritable ? handle : null,
      // Save All and page changes can finish encoding out of order. Always
      // start from the last successful write, never from a stale snapshot.
      save(page, name, blob, download) {
        const run = async () => {
          const old = members.get(key(page.path));
          const path = /\.ps[db]$/i.test(page.path) ? page.path : page.path.replace(/\.[^.]+$/, name.slice(name.lastIndexOf(".")));
          const previous = members.get(key(path));
          check(old && (!previous || previous === old) && blob.size <= MAX_ENTRY);
          const next = { name: path, size: blob.size, blob, time: Math.floor(Date.now() / 1000) };
          const entries = Array.from(members.values()).filter((entry) => entry !== previous);
          entries.push(next);
          check(entries.length <= MAX_ENTRIES && entries.reduce((sum, entry) => sum + entry.size, 0) <= MAX_TOTAL);
          if (source.rewrite) {
            const saved = !download && archive.target === handle && await source.rewrite(next, previous);
            if (saved) {
              stamp = saved;
              // The new record is now readable on disk. A retained Blob for
              // every page would keep the entire edited chapter in memory.
              delete next.blob;
              members.set(key(path), next);
              return pageHandle(next, name);
            }
            // A download must remain a self-contained snapshot, including
            // untouched ancillary files and the original archive comment.
            const current = await source.snapshot();
            const bytes = await current.arrayBuffer();
            const full = rar ? await readRar(bytes) : zipEntries(bytes, true);
            for (const packed of full.entries) {
              const entry = members.get(key(packed.name));
              check(entry);
              Object.assign(entry, packed);
            }
            source = full;
          }
          if (!rar) {
            // Compress only the new PSD. Its packed record is reused on the next save.
            const packed = await writeArchive([{ name: path, data: new Uint8Array(await blob.arrayBuffer()) }]);
            Object.assign(next, zipEntries(await packed.arrayBuffer(), true).entries[0]);
          }
          const result = rar ? await writeRar(entries, source.comments) : await writeArchive(entries, source.comment);
          check(result.size <= MAX_TOTAL);
          if (download) {
            await download(result, archive.name);
            // Future saves belong to this copy, even if permission changes.
            archive.target = null;
          } else {
            const target = archive.target;
            const stream = await target.createWritable({ mode: "exclusive" });
            try {
              const current = await target.getFile();
              if (stamp.size !== current.size || stamp.lastModified !== current.lastModified) throw new Error("archive changed", { cause: "changed" });
              await stream.write(result);
              await stream.close();
            } catch (error) {
              await stream.abort?.().catch(() => {});
              throw error;
            }
            stamp = await target.getFile();
          }
          members.set(key(path), next);
          return pageHandle(next, name);
        };
        const saved = queue.then(run);
        queue = saved.catch(() => {});
        return saved;
      },
    };
    const readPage = async (entry, name, edit) => {
      const current = source.rewrite ? members.get(key(entry.name)) || entry : entry;
      const options = { type: mime(name), lastModified: current.time ? current.time * 1000 : file.lastModified };
      if (!current.blob && source.readFile) return source.readFile(current, name, options, edit);
      const body = current.blob || await source.read(current);
      return new File([body], name, options);
    };
    const pageHandle = (entry, name) => ({
      kind: "archive", name, path: entry.name, archive,
      isSameEntry: async (other) => other?.archive === archive && other.path === entry.name,
      getFile: () => readPage(entry, name, false),
      ...(source.readFile ? { openSource: () => readPage(entry, name, true) } : {}),
      // A save can replace the member or turn the archive into a download.
      // Resolve both against the current source, just like readPage.
      ...(source.readPreview ? { readPreview: (ask, longest, display) => {
        const current = members.get(key(entry.name)) || entry;
        if (!current.blob) return source.readPreview?.(current, ask, longest, display);
      } } : {}),
      ...(source.memberRevision ? { memberRevision: () => {
        const current = members.get(key(entry.name)) || entry;
        if (!current.blob) return source.memberRevision?.(current);
      } } : {}),
      ...(source.readMetadata ? { psdMetadata: (typed) => {
        const current = members.get(key(entry.name)) || entry;
        if (!current.blob) return source.readMetadata?.(current, typed);
      } } : {}),
    });
    const entries = pages.map((entry) => {
      const name = pathOf(entry).slice(prefix);
      return { file: { name }, handle: pageHandle(entry, name) };
    });
    return { entries, archive };
  };
  window.TypeRChapterArchive = { open };
})();
