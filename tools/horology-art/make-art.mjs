// Dev-time only (not shipped): renders tools/horology-art/art.html in headless Chromium and writes
// apps/szs_horology/art/art.json: { v, items: [{ name, format, w, h, sampling, bytes, data }], hands, glyphs, dials }.
// data = the item's pixels (r8: one byte a pixel, rgba8: RGBA rows), raw deflate, base64.
//   bgY     r8 1920 x 720   the static background's luma (BT.601, full range)
//   bgC     r8  960 x 720   its chroma at half resolution: Cb in the top half (960 x 360), Cr in the bottom half
//   bgYk, bgCk              the same for the black background (the round dials alone, Look > Background: Black)
//   bgYb, bgCb, bgYbk, bgCbk  the BMW look's plate and black backgrounds (Look > Style: BMW)
//   bgYd, bgCd, bgYdk, bgCdk  the dark look's plate and black backgrounds (Look > Style: Dark; its needles are handsB tinted red)
//   handsB  rgba8           the BMW look's needles, as hands (the shader tints their luma orange-red)
//   hands   rgba8           the hands flat at angle 0: r luma x coverage, g coverage, b the shadow's coverage
//   glyphs  r8              the speed digits and the gear labels (coverage)
// Asserts the layer's renderer memory (stages.js memoryOf: every asset counted twice, as cluster-render does) is within
// config memoryBudgetBytes for each background (the cover loads only the one it shows). Also writes docs/preview.png: the page's own canvas drawing at demo values.
// The page loads Barlow Semi Condensed (SIL OFL 1.1) from Google Fonts, so this needs the network; it throws if the
// face does not load. The same source gives the same file (seeded noise, deflate level 9, items in a fixed order).
//   PLAYWRIGHT=<path to playwright/index.mjs> node tools/horology-art/make-art.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const cfg = require(path.join(root, 'apps/szs_horology/config.js'));
const ST = require(path.join(root, 'apps/szs_horology/stages.js'));
const out = path.join(root, 'apps/szs_horology/art/art.json');
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');

const W = 1920, H = 720;
const browser = await chromium.launch({ args: ['--font-render-hinting=none'] });
try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.goto('file://' + path.join(here, 'art.html'));
    const art = await page.evaluate(() => window.makeArt());
    // the background as luma + half-resolution chroma (Cb over Cr)
    const yc = (b64) => {
        const rgba = Buffer.from(b64, 'base64');
        if (rgba.length !== W * H * 4) throw new Error('bg: ' + rgba.length + ' bytes');
        const Y = Buffer.alloc(W * H), C = Buffer.alloc(W * H / 2), cb = new Float64Array(W * H), cr = new Float64Array(W * H);
        for (let p = 0; p < W * H; p++) {
            const r = rgba[p * 4], g = rgba[p * 4 + 1], b = rgba[p * 4 + 2];
            Y[p] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
            cb[p] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
            cr[p] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
        const hw = W / 2, hh = H / 2, clamp8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
        for (let y = 0; y < hh; y++) {
            for (let x = 0; x < hw; x++) {
                const a = 2 * y * W + 2 * x, q = [a, a + 1, a + W, a + W + 1];
                C[y * hw + x] = clamp8(q.reduce((s, i) => s + cb[i], 0) / 4);
                C[(hh + y) * hw + x] = clamp8(q.reduce((s, i) => s + cr[i], 0) / 4);
            }
        }
        return [Y, C];
    };
    const hw = W / 2;
    const [Y, C] = yc(art.bg), [Yk, Ck] = yc(art.bgBlack), [Yb, Cb] = yc(art.bmw.bg), [Ybk, Cbk] = yc(art.bmw.bgBlack), [Yd, Cd] = yc(art.dark.bg), [Ydk, Cdk] = yc(art.dark.bgBlack);
    const raw = [
        ['bgY', 'r8', W, H, 'nearest', Y],
        ['bgC', 'r8', hw, H, 'bilinear', C],
        ['bgYk', 'r8', W, H, 'nearest', Yk],
        ['bgCk', 'r8', hw, H, 'bilinear', Ck],
        ['bgYb', 'r8', W, H, 'nearest', Yb],
        ['bgCb', 'r8', hw, H, 'bilinear', Cb],
        ['bgYbk', 'r8', W, H, 'nearest', Ybk],
        ['bgCbk', 'r8', hw, H, 'bilinear', Cbk],
        ['bgYd', 'r8', W, H, 'nearest', Yd],
        ['bgCd', 'r8', hw, H, 'bilinear', Cd],
        ['bgYdk', 'r8', W, H, 'nearest', Ydk],
        ['bgCdk', 'r8', hw, H, 'bilinear', Cdk],
        ['hands', 'rgba8', art.hands.w, art.hands.h, 'bilinear', Buffer.from(art.hands.data, 'base64')],
        ['handsB', 'rgba8', art.bmw.hands.w, art.bmw.hands.h, 'bilinear', Buffer.from(art.bmw.hands.data, 'base64')],
        ['glyphs', 'r8', art.glyphs.w, art.glyphs.h, 'nearest', Buffer.from(art.glyphs.data, 'base64')],
    ];
    const items = raw.map(([name, format, w, h, sampling, px]) => {
        if (px.length !== w * h * (format === 'r8' ? 1 : 4)) throw new Error(name + ': ' + px.length + ' bytes');
        const z = zlib.deflateRawSync(px, { level: 9 });
        console.log(name.padEnd(8) + String(px.length).padStart(9) + ' bytes, ' + String(z.length).padStart(7) + ' deflated');
        return { name, format, w, h, sampling, bytes: px.length, data: z.toString('base64') };
    });
    delete art.hands.data; delete art.bmw.hands.data; delete art.glyphs.data;
    const json = { v: 1, items, hands: art.hands, handsB: art.bmw.hands, glyphs: art.glyphs, dials: art.dials };
    ST.STYLES.forEach((st) => ST.THEMES.forEach((th) => {
        const total = ST.memoryOf(json, st, th);
        console.log('renderer memory (' + st + ', ' + th + '): ' + total + ' bytes counted (budget ' + cfg.memoryBudgetBytes + ')');
        if (total > cfg.memoryBudgetBytes) throw new Error('over the renderer memory budget');
    }));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(json) + '\n');
    console.log('wrote ' + out + ' (' + fs.statSync(out).size + ' bytes)');

    await page.evaluate(() => window.preview(214, 7300, 'D3', 102, 84, 58, 41, 175, 12, 'sport'));
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    await page.locator('#cv').screenshot({ path: path.join(root, 'docs/preview.png') });
    console.log('wrote docs/preview.png');
} finally {
    await browser.close();
}
