// The picture behind the Mac installer's window (build/background.png and @2x), drawn as two manga
// panels: the app's icon speaks from the first, the Applications folder waits in the second.
//
//   node scripts/dmg-background.js     writes both sizes in build/
//
// Needs Google Chrome and the Sakana font, installed (or FONT, the path of its file).
// electron-builder makes the window the size of the picture and puts the icons where package.json
// says (build.dmg.contents): APP and FOLDER below are those same places. Finder's title bar takes
// the height of the window, so the picture's last 32 pixels are never seen, and Finder writes the
// icons' names in black even in dark mode: what is under them stays white.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BUILD = path.resolve(__dirname, '..', 'build');
const FONT = process.env.FONT || path.join(os.homedir(), 'Library', 'Fonts', 'Sakana-Regular.otf');
const { dmg } = require('../package.json').build;
const [APP, FOLDER] = dmg.contents;
const W = 660, H = 432, BOTTOM = 384;
const INK = '#161414', BLUE = '#1250aa';

// The same drawing at every run
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const n = (v) => v.toFixed(2);

const LEFT = `16,16 366,16 318,${BOTTOM} 16,${BOTTOM}`;
const RIGHT = `378,16 644,16 644,${BOTTOM} 330,${BOTTOM}`;

// Screentone: dots at 45°, smaller and smaller towards the app's icon
function tone() {
  const step = 5.2;
  let dots = '';
  for (let row = 0; row * step / 2 < H; row++) {
    for (let col = 0; col * step < 380; col++) {
      const x = col * step + (row % 2 ? step / 2 : 0), y = row * step / 2;
      const far = Math.hypot((x - APP.x) / 1.05, (y - APP.y - 22) / 1.02);
      const r = Math.min(1, Math.max(0, (far - 118) / 150)) * 2.5;
      if (r > 0.25) dots += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}"/>`;
    }
  }
  return dots;
}

// Focus lines: thin wedges from the panel's edges, that stop around the folder and its name
function focus() {
  let lines = '';
  const cx = FOLDER.x, cy = FOLDER.y + 14;
  for (let a = 0; a < Math.PI * 2; a += 0.016 + random() * 0.034) {
    const inner = 1 + random() * 0.32, half = 0.003 + random() * 0.0085;
    const at = (angle, rx, ry) => `${n(cx + Math.cos(angle) * rx)},${n(cy + Math.sin(angle) * ry)}`;
    lines += `<polygon points="${at(a, 112 * inner, 108 * inner)} ${at(a - half, 420, 420)} ${at(a + half, 420, 420)}"/>`;
  }
  return lines;
}

// The arrow leaves its panel: speed lines, then a solid head
function arrow() {
  const y = APP.y, from = APP.x + 82, to = FOLDER.x - 80;
  const head = to - 44;
  const body = `M${from + 26},${y - 9} L${head},${y - 13} L${head - 5},${y - 33} L${to},${y} L${head - 5},${y + 33} L${head},${y + 13} L${from + 26},${y + 9} L${from + 40},${y + 4} L${from + 6},${y + 2} L${from + 34},${y - 3} Z`;
  const speed = [[-19, 14, 62], [20, 4, 54], [-26, 38, 74], [27, 30, 72]]
    .map(([dy, a, b]) => `<path d="M${from + a},${y + dy} L${from + b},${y + dy - 1.3} L${from + b},${y + dy + 1.3} Z"/>`).join('');
  return `<path d="${body}" fill="#fff" stroke="#fff" stroke-width="13" stroke-linejoin="round"/>
    <g fill="${INK}" stroke="#fff" stroke-width="4" paint-order="stroke">${speed}</g>
    <path d="${body}" fill="${BLUE}" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>`;
}

// The bubble, its tail towards the icon
function bubble() {
  const cx = 198, cy = 84, rx = 132, ry = 49;
  const oval = `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>`;
  const tail = `<path d="M182,122 C184,142 180,154 170,166 C192,158 210,144 218,126 Z"/>`;
  return `<g fill="${INK}" stroke="${INK}" stroke-width="5" stroke-linejoin="round">${oval}${tail}</g>
    <g fill="#fff">${oval}${tail}</g>
    <g font-family="Lettering" font-size="21" text-anchor="middle" fill="${INK}">
      <text x="${cx}" y="${cy - 5}">DRAG ME INTO</text>
      <text x="${cx}" y="${cy + 21}">APPLICATIONS!</text>
    </g>`;
}

const page = `<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: Lettering; src: url(data:font/otf;base64,${fs.readFileSync(FONT).toString('base64')}); }
  body { margin: 0; background: #fff; } svg { display: block; }
</style>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <clipPath id="left"><polygon points="${LEFT}"/></clipPath>
  <clipPath id="right"><polygon points="${RIGHT}"/></clipPath>
  <rect width="${W}" height="${H}" fill="#fff"/>
  <g clip-path="url(#left)" fill="${INK}">${tone()}</g>
  <g clip-path="url(#right)" fill="${INK}">${focus()}</g>
  <g fill="none" stroke="${INK}" stroke-width="3.5" stroke-linejoin="miter"><polygon points="${LEFT}"/><polygon points="${RIGHT}"/></g>
  ${arrow()}
  ${bubble()}
</svg>`;

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    for (const [scale, name] of [[1, 'background.png'], [2, 'background@2x.png']]) {
      const tab = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
      await tab.setContent(page);
      await tab.evaluate(() => document.fonts.load('21px Lettering').then(() => document.fonts.ready));
      await tab.screenshot({ path: path.join(BUILD, name) });
      await tab.close();
    }
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
