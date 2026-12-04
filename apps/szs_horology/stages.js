'use strict';
/**
 * stages.js - what the cover and the KNOWN test step put on cluster-render's `panel` target, one layer a stage, in the
 * order output.js builds them (each confirmed by the renderer's status before the next). Pure: no I/O, Node 8.
 *
 *   horologyStages(art, cfg, style, theme)  the cover: 1 layer over the whole panel, opaque (shader.dialsFs); style
 *                            'plate' (default) or 'black' picks the background, theme 'watch' (default), 'bmw' or 'dark' the look
 *       1 DIALS  the static background (bgY luma + bgC half-resolution chroma): two centre dials side by side (speed
 *                left, revs right) and the combo dials in the corners; the speed and revs digits, the gear and the drive
 *                mode (glyph quads), the eight hands (hand sprites turned in the shader, each with its shadow), the hub caps
 *   knownStages(card, cfg)   the KNOWN step: G's Dash's full-screen cluster test shape: one layer over the panel, one r8
 *                            1024 x 576 bilinear asset (card: its pixels)
 *   memoryOf(art, style, theme)  the cover's share of the renderer's pixel memory: every asset, counted twice (cluster-render)
 *   textQuads(glyphs, f)     the live text as S.QUADS glyph quads, null where unused: 0-2 the speed digits, 3-6 the revs'
 *                            digits, 7 the gear, 8 the drive mode; each [x, y on the panel, x, y in the atlas]
 *   angles(f)                the frame's values as the hands' angles in radians (NONE: no hand)
 * A stage: { id, name, what, rect, z, fs, assets: [{ name, format, w, h, sampling, px() }], binds: { sampler: asset },
 *   statics() -> uniforms after the bind, live(frame) -> uniforms on show and update, on(frame) -> used at all }
 * Uniforms: [[name, values, opts]].
 */
const zlib = require('zlib');
const S = require('./shader');

const PANEL = { x: 0, y: 0, w: 1920, h: 720 };
const DEG = Math.PI / 180;
/** No value: the hand is not drawn (never parked at zero). */
const NONE = -100;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const isNum = (x) => typeof x === 'number' && isFinite(x);
/** v on the scale mn..mx as an angle from a0 to a1 degrees (clamped to the scale), in radians; none -> NONE. */
const ang = (v, mn, mx, a0, a1) => (isNum(v) ? (a0 + (a1 - a0) * clamp01((v - mn) / (mx - mn))) * DEG : NONE);
/**
 * The scales, as printed on the art (tools/horology-art/art.html): speed 0..260 km/h and revs 0..8000 rpm on the two centre
 * dials' outer tracks (the same sweep), power 0..300 kW,
 * the e-motor ring 0..80 with its charge zone to -30, the temperatures 50..130 C (oil up the left, coolant down the
 * right), charge and fuel 0..100 %.
 */
const SCALE = {
    speed: (v) => ang(v, 0, 260, 140, 400),
    rpm: (v) => ang(isNum(v) ? v / 1000 : v, 0, 8, 140, 400),
    power: (v) => ang(v, 0, 300, 130, 410),
    emotor: (v) => (!isNum(v) ? NONE : v >= 0 ? ang(v, 0, 80, 153, 387) : (153 + Math.max(-30, v) * 1.8) * DEG),
    oil: (v) => ang(v, 50, 130, 200, 340),
    coolant: (v) => ang(v, 50, 130, 160, 20),
    pct: (v) => ang(v, 0, 100, 135, 405),
};
const r4 = (x) => Math.round(x * 1e4) / 1e4;
function angles(f) {
    return {
        a0: [SCALE.speed(f.speed), SCALE.rpm(f.rpm), SCALE.power(f.power), SCALE.emotor(f.emotor)].map(r4),
        a1: [SCALE.oil(f.oil), SCALE.coolant(f.coolant), SCALE.pct(f.charge), SCALE.pct(f.fuel)].map(r4),
    };
}

/**
 * The live text (glyphs: art.json's table) as S.QUADS quads, null where unused: the speed's three digits ('---' without a
 * speed) centred on the speed spot, the revs to the nearest 10 ('----' without them) centred on the revs spot, the gear
 * label, the drive mode's word (none without a known mode). Each quad: [x, y on the panel, x, y of its slot in the atlas].
 */
function textQuads(glyphs, f) {
    const q = [];
    for (let i = 0; i < S.QUADS; i++) q.push(null);
    if (!glyphs || !glyphs.cells || !glyphs.slot) return q;
    const C = glyphs.cells, sd = glyphs.slot.s;
    const run = (txt, spot, at) => {
        const cells = txt.split('').map((ch) => C['s' + ch]).filter(Boolean);
        let x = spot.cx - cells.reduce((s, c) => s + c.adv, 0) / 2;
        cells.forEach((c, i) => { q[at + i] = [Math.round(x) - sd.ox, Math.round(spot.cy) - sd.oy, c.x, c.y]; x += c.adv; });
    };
    const sp = isNum(f.speed) ? String(Math.min(999, Math.max(0, Math.round(f.speed)))) : '---';
    run(sp.length < 3 ? '000'.slice(sp.length) + sp : sp, glyphs.speed, 0);
    run(isNum(f.rpm) ? String(Math.min(9990, Math.max(0, Math.round(f.rpm / 10) * 10))) : '----', glyphs.rpm, 3);
    const label = (cell, spot, k, at) => { if (cell) q[at] = [Math.round(spot.cx) - glyphs.slot[k].ox, Math.round(spot.cy) - glyphs.slot[k].oy, cell.x, cell.y]; };
    label(C['g' + (f.gear || '-')] || C['g-'], glyphs.gear, 'g', 7);
    label(typeof f.mode === 'string' ? C['m' + f.mode] : null, glyphs.mode, 'm', 8);
    return q;
}

const itemOf = (art, n) => (art.items || []).filter((x) => x.name === n)[0];
const decoded = new WeakMap();
/** An art item's pixels (inflated once per art object). */
function pixelsOf(art, n) {
    let m = decoded.get(art);
    if (!m) { m = {}; decoded.set(art, m); }
    if (!m[n]) {
        const it = itemOf(art, n);
        if (!it) throw new Error('art.json has no ' + n);
        const px = zlib.inflateRawSync(Buffer.from(it.data, 'base64'));
        if (px.length !== it.w * it.h * (it.format === 'r8' ? 1 : 4)) throw new Error('art.json ' + n + ': ' + px.length + ' bytes');
        m[n] = px;
    }
    return m[n];
}
const artAsset = (art, n) => {
    const it = itemOf(art, n) || { w: 0, h: 0, format: 'r8' };
    return { name: n, format: it.format, w: it.w, h: it.h, sampling: it.sampling || 'nearest', px: () => pixelsOf(art, n) };
};
const ART_ITEMS = ['bgY', 'bgC', 'bgYk', 'bgCk', 'bgYb', 'bgCb', 'bgYbk', 'bgCbk', 'bgYd', 'bgCd', 'bgYdk', 'bgCdk', 'hands', 'handsB', 'glyphs'];
/** Look > Background: each dial set in a polished steel collar ('plate'), or the round dials alone on black. */
const STYLES = ['plate', 'black'];
/** Look > Style: the watch (steel hands, orange zone, jewels), BMW (orange-red needles, red zone, brushed aluminium) or
 * dark (the BMW pieces in dark gunmetal, red needles and zone, blue lit lines and caps). */
const THEMES = ['watch', 'bmw', 'dark'];
const bgOf = (style, theme) => { const t = (theme === 'bmw' ? 'b' : theme === 'dark' ? 'd' : '') + (style === 'black' ? 'k' : ''); return ['bgY' + t, 'bgC' + t]; };

function horologyStages(art, cfg, style, theme) {
    const B = cfg.build, bg = bgOf(style, theme), hn = theme === 'bmw' || theme === 'dark' ? 'handsB' : 'hands';
    const level = (f) => (typeof f.level === 'number' ? f.level : 1);
    return [{
        id: 'dials', name: 'DIALS', what: 'the dials: background, hands, speed and gear', rect: PANEL, z: B.z,
        fs: S.dialsFs(art, theme),
        assets: bg.concat([hn, 'glyphs']).map((n) => artAsset(art, n)),
        binds: { u_y: bg[0], u_c: bg[1], u_hands: hn, u_glyphs: 'glyphs' },
        statics: () => [],
        live: (f) => {
            const a = angles(f), q = [];
            textQuads(art.glyphs, f).forEach((x) => Array.prototype.push.apply(q, x || [-1, 0, 0, 0]));
            return [['u_a0', a.a0], ['u_a1', a.a1], ['u_q', q, { type: 'vec4' }], ['u_misc', [level(f), 0, 0, 0]]];
        },
        on: () => true,
    }];
}

const KNOWN = { w: 1024, h: 576 };
/** The KNOWN step's test card: Canvas (kit/canvas) 1024 x 576, white on black, as r8 (its red channel). */
function knownCard(Canvas, version) {
    const W = KNOWN.w, H = KNOWN.h, cv = new Canvas(W, H).clear('#000000');
    for (let x = 64; x < W; x += 64) cv.fillRect(x, 0, 2, H, '#303030');
    for (let y = 64; y < H; y += 64) cv.fillRect(0, y, W, 2, '#303030');
    [[0, 0, W, 10], [0, H - 10, W, 10], [0, 0, 10, H], [W - 10, 0, 10, H]].forEach((r) => cv.fillRect(r[0], r[1], r[2], r[3], '#ffffff'));
    const t = (s, y, size) => cv.text(s, W / 2, y, size, '#ffffff', { align: 'center', font: 'bold', literal: true });
    t('KNOWN-GOOD TEST', 190, 92);
    t('HOROLOGY ' + (version || ''), 300, 60);
    t('THE DIALS AND THIS CARD ARE BOTH OURS', 410, 34);
    t('ONE LAYER COVERS THE WHOLE 1920 x 720 PANEL', 490, 34);
    const px = Buffer.alloc(W * H);
    for (let i = 0; i < W * H; i++) px[i] = cv.d[i * 4];
    return px;
}
/** The KNOWN step (G's Dash's full-screen test shape). card(): the 1024 x 576 r8 test card's pixels. */
function knownStages(card, cfg) {
    return [{
        id: 'known', name: 'KNOWN', what: 'one layer over the whole panel, one 1 MiB asset (G\'s Dash\'s test shape)',
        rect: PANEL, z: cfg.build.z, fs: S.knownFs(),
        assets: [{ name: 'card', format: 'r8', w: KNOWN.w, h: KNOWN.h, sampling: 'bilinear', px: card }],
        binds: { u_lab: 'card' }, statics: () => [],
        live: (f) => [['u_val', [typeof f.mph === 'number' ? Math.round(f.mph * 10) / 10 : -1, typeof f.rpm === 'number' ? Math.round(f.rpm / 10) / 100 : -1, 0, 0]]],
        on: () => true,
    }];
}

const bytesOf = (a) => a.w * a.h * (a.format === 'r8' ? 1 : 4);
/** The renderer memory the cover's assets take, as cluster-render counts it (each asset's pixels twice). */
function memoryOf(art, style, theme) {
    const seen = {};
    let b = 0;
    horologyStages(art, require('./config'), style, theme).forEach((s) => s.assets.forEach((a) => { if (!seen[a.name]) { seen[a.name] = true; b += bytesOf(a) * 2; } }));
    return b;
}

module.exports = { STYLES, THEMES, horologyStages, knownStages, knownCard, memoryOf, textQuads, angles, SCALE, NONE, PANEL, KNOWN, ART_ITEMS, bytesOf, pixelsOf };
