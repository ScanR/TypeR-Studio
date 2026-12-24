#!/bin/bash
# Copies TypeR's own panel build into the demo, unchanged. Run it after
# `npm run build` in the TypeR repository:
#   scripts/sync-panel.sh ~/Desktop/TypeR
set -euo pipefail
SOURCE="${1:-$HOME/Desktop/TypeR}"
TARGET="$(cd "$(dirname "$0")/.." && pwd)/web/panel"
# Keep Studio's finder in step with the panel's own search, even before its
# settings dialog has been loaded. The bridge supplies the translated strings.
settings="$(cd "$SOURCE" && node <<'NODE'
const load = require("./scripts/helpers/loadAppModule")();
const { SECTIONS } = load("app_src/settingsSearch.js", "export { SECTIONS };");
// Studio manages themes itself. The optional entries require Photoshop.
const sections = SECTIONS.filter(({ tab, group }) => tab !== "debug" && group !== "settingsGroupTheme")
  .map(section => ({ ...section, entries: section.entries.filter(entry => !entry.requires) }))
  .filter(section => section.entries.length);
console.log(JSON.stringify(sections, null, 2));
NODE
)"
find "$TARGET" -mindepth 1 ! -name index.html -delete
mkdir -p "$TARGET/assets" "$TARGET/locale"
printf '%s\n' "$settings" > "$TARGET/settings.json"
cp "$SOURCE"/app/modern.* "$TARGET/"
rm -f "$TARGET/modern.html"
# The Topcoat stylesheets: the two hashed files the panel's theme manager loads
find "$SOURCE/app" -maxdepth 1 -type f -name '*.css' ! -name 'modern.*' ! -name 'legacy.*' -exec cp {} "$TARGET/" \;
cp "$SOURCE"/app/assets/*.png "$TARGET/assets/"
cp "$SOURCE/locale/messages.properties" "$TARGET/locale/"
for dir in "$SOURCE"/locale/*/; do
  name="$(basename "$dir")"
  mkdir -p "$TARGET/locale/$name"
  cp "$dir/messages.properties" "$TARGET/locale/$name/"
done
# What the service worker (web/sw.js) keeps for offline use. Keep the previous hashed files for
# one release too: a browser's cached modern.index.js can still ask for them (git restore them).
(cd "$TARGET" && find . -type f ! -name index.html ! -name files.json ! -path './locale/*' ! -name '*.LICENSE.txt' | sed 's#^\./##' | sort | python3 -c 'import sys, json; print(json.dumps([line.strip() for line in sys.stdin]))') > "$TARGET/files.json"
echo "Panel copied from $SOURCE."
