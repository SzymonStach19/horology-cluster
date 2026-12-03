'use strict';
/* hybrid.js: the PHEV decoders, the engine's power and the e-motor ring's value; stages.js: the hands' angles on the
 * printed scales (no hand without a value), the speed and gear quads, the one opaque layer within its memory. */
const assert = require('assert');
const H = require('../../apps/szs_horology/hybrid');
const L = require('../../apps/szs_horology/logic');
const cfg = require('../../apps/szs_horology/config');
const ST = require('../../apps/szs_horology/stages');
const S = require('../../apps/szs_horology/shader');
const ART = require('../../apps/szs_horology/art/art.json');

const sc = (k, raw) => { const c = cfg.scaling[k]; return typeof raw !== 'number' || raw === c.invalid ? null : raw * c.factor + c.offset; };
const DEG = Math.PI / 180;
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-3, what + ': ' + a + ' vs ' + b);

module.exports = [
    ['decodeNeedle: a plain record, one in a list, 255 is no value', () => {
        const f = (d, r) => ({ displayActualValuePowerRelativeDrivingElectric: d, displayActualValuePowerRelativeRecuperation: r });
        assert.deepStrictEqual(H.decodeNeedle(f(40, 0)), { drive: 40, recup: 0 });
        assert.deepStrictEqual(H.decodeNeedle({ list: [f(0, 25)] }), { drive: 0, recup: 25 });
        assert.deepStrictEqual(H.decodeNeedle(f(130, 0)), { drive: 100, recup: 0 }, 'capped at 100 %');
        assert.strictEqual(H.decodeNeedle(f(255, 0)), null);
        assert.strictEqual(H.decodeNeedle(null), null);
        assert.strictEqual(H.decodeNeedle('x'), null);
    }],
    ['decodeSoc (half percent, as Eco Quest), decodeHvTemp, decodeOpMode, decodeErange', () => {
        assert.strictEqual(H.decodeSoc({ displayChargingConditionHighVoltageStorage: 126 }), 63);
        assert.strictEqual(H.decodeSoc(200), 100);
        assert.strictEqual(H.decodeSoc(150), 75, 'over 100 raw is still a charge (no s <= 100 cut)');
        assert.strictEqual(H.decodeSoc({ displayChargingConditionHighVoltageStorage: 254 }), null);
        assert.strictEqual(H.decodeSoc(-1), null);
        assert.strictEqual(H.decodeHvTemp({ actualValueTemperatureHighVoltageStorage: 75 }, sc), 25);
        assert.strictEqual(H.decodeHvTemp({ actualValueTemperatureHighVoltageStorage: 255 }, sc), null);
        assert.strictEqual(H.decodeOpMode({ displayOperatingModeDriveHybrid: 3 }), 3);
        assert.strictEqual(H.decodeOpMode({ displayOperatingModeDriveHybrid: 4095 }), null);
        assert.strictEqual(H.decodeErange({ displayRangeElectricVehicle: 42 }, false), 42);
        assert.ok(Math.abs(H.decodeErange({ displayRangeElectricVehicle: 10 }, true) - 16.09344) < 1e-9);
    }],
    ['enginePower: Nm x rpm / 9549, never under 0, none without both', () => {
        near(H.enginePower(450, 4000), 450 * 4000 / 9549, 'power');
        assert.strictEqual(H.enginePower(-50, 3000), 0, 'engine braking reads 0');
        assert.strictEqual(H.enginePower(null, 3000), null);
        assert.strictEqual(H.enginePower(300, undefined), null);
    }],
    ['emotorScale: drive 0..100 % -> 0..80, recuperation -> 0..-30, none without the needle', () => {
        assert.strictEqual(H.emotorScale(50, 0), 40);
        assert.strictEqual(H.emotorScale(100, 0), 80);
        assert.strictEqual(H.emotorScale(0, 100), -30);
        assert.strictEqual(H.emotorScale(0, 50), -15);
        assert.strictEqual(H.emotorScale(0, 0), 0);
        assert.strictEqual(H.emotorScale(null, null), null);
    }],
    ['gearLabel: P R N D as they are, an engaged gear in D as D and its digit, - otherwise', () => {
        assert.strictEqual(L.gearLabel('P', 0), 'P');
        assert.strictEqual(L.gearLabel('D', 3), 'D3');
        assert.strictEqual(L.gearLabel('D', null), 'D');
        assert.strictEqual(L.gearLabel(undefined, -1), 'R');
        assert.strictEqual(L.gearLabel('X', 2), '-');
        // every label the gear spot can show has a glyph cell
        ['P', 'R', 'N', 'D', '-'].concat([1, 2, 3, 4, 5, 6, 7, 8].map((g) => 'D' + g)).forEach((g) => assert.ok(ART.glyphs.cells['g' + g], g));
    }],
    ['angles: each value on its printed scale, clamped to it; no value -> no hand (NONE), never parked at zero', () => {
        const a = ST.angles({ speed: 0, rpm: 8000, power: 300, emotor: 0, oil: 50, coolant: 130, charge: 100, fuel: 0 });
        near(a.a0[0], 140 * DEG, 'speed 0 at 140 deg'); near(a.a0[1], 405 * DEG, 'revs 8 at 405 deg'); near(a.a0[2], 410 * DEG, 'power 300');
        near(a.a0[3], 153 * DEG, 'e-motor 0'); near(a.a1[0], 200 * DEG, 'oil 50'); near(a.a1[1], 20 * DEG, 'coolant 130 down the right');
        near(a.a1[2], 405 * DEG, 'charge 100'); near(a.a1[3], 135 * DEG, 'fuel 0');
        near(ST.angles({ speed: 400 }).a0[0], 400 * DEG, 'past the end: clamped');
        near(ST.angles({ emotor: -30 }).a0[3], (153 - 54) * DEG, 'full recuperation');
        near(ST.angles({ emotor: -99 }).a0[3], (153 - 54) * DEG, 'clamped at -30');
        const none = ST.angles({});
        none.a0.concat(none.a1).forEach((x) => assert.strictEqual(x, ST.NONE));
        assert.ok(ST.NONE < -50, 'the shader skips angles under -50');
    }],
    ['textQuads: three speed digits (padded, --- without a speed) and the gear, at most QUADS', () => {
        const q = ST.textQuads(ART.glyphs, { speed: 7, gear: 'N' });
        assert.strictEqual(q.length, 4);
        assert.ok(q.length <= S.QUADS);
        const C = ART.glyphs.cells;
        assert.deepStrictEqual(q.slice(0, 3).map((x) => x.src.slice(0, 2)), [[C.s0.x, C.s0.y], [C.s0.x, C.s0.y], [C.s7.x, C.s7.y]], '007');
        assert.deepStrictEqual(q[3].src.slice(0, 2), [C.gN.x, C.gN.y]);
        assert.ok(q[0].dst[0] < q[1].dst[0] && q[1].dst[0] < q[2].dst[0], 'left to right');
        const dash = ST.textQuads(ART.glyphs, {});
        assert.deepStrictEqual(dash.slice(0, 3).map((x) => x.src.slice(0, 2)), [0, 1, 2].map(() => [C['s-'].x, C['s-'].y]), '---');
        assert.deepStrictEqual(dash[3].src.slice(0, 2), [C['g-'].x, C['g-'].y], 'no gear: -');
        // the digits sit centred on the speed spot
        const mid = (q[0].dst[0] + q[0].dst[2] / 2 + q[2].dst[0] + q[2].dst[2] / 2) / 2;
        assert.ok(Math.abs(mid - ART.glyphs.speed.cx) < 20, 'centred: ' + mid);
        assert.deepStrictEqual(ST.textQuads(null, { speed: 1 }), []);
    }],
    ['the cover: one opaque DIALS layer over the whole panel, its four assets within the memory budget', () => {
        const st = ST.horologyStages(ART, cfg);
        assert.deepStrictEqual(st.map((s) => s.name), ['DIALS']);
        assert.deepStrictEqual(st[0].rect, { x: 0, y: 0, w: 1920, h: 720 });
        assert.deepStrictEqual(st[0].assets.map((a) => [a.name, a.format, a.w, a.h]),
            [['bgY', 'r8', 1920, 720], ['bgC', 'r8', 960, 720], ['hands', 'rgba8', ART.hands.w, ART.hands.h], ['glyphs', 'r8', ART.glyphs.w, ART.glyphs.h]]);
        st[0].assets.forEach((a) => assert.strictEqual(a.px().length, ST.bytesOf(a), a.name));
        assert.ok(ST.memoryOf(ART) <= cfg.memoryBudgetBytes, 'memory ' + ST.memoryOf(ART));
        assert.ok(cfg.memoryBudgetBytes <= cfg.renderer.pixelBytes * 0.35, 'well under the 16 MiB every app shares');
        const live = st[0].live({ speed: 100, level: 0.5 }), names = live.map((u) => u[0]);
        assert.deepStrictEqual(names, ['u_a0', 'u_a1', 'u_dst', 'u_src', 'u_misc']);
        assert.strictEqual(live[2][1].length, 4 * S.QUADS);
        assert.deepStrictEqual(live[4][1], [0.5, 0, 0, 0]);
    }],
    ['Look > Background: Black swaps only the background pair (bgYk, bgCk), the same memory; anything else is the plate', () => {
        const k = ST.horologyStages(ART, cfg, 'black')[0], p = ST.horologyStages(ART, cfg, 'nonsense')[0];
        assert.deepStrictEqual(k.assets.map((a) => a.name), ['bgYk', 'bgCk', 'hands', 'glyphs']);
        assert.deepStrictEqual([k.binds.u_y, k.binds.u_c], ['bgYk', 'bgCk']);
        assert.deepStrictEqual(p.assets.map((a) => a.name), ['bgY', 'bgC', 'hands', 'glyphs']);
        ST.STYLES.forEach((st) => assert.ok(ST.memoryOf(ART, st) <= cfg.memoryBudgetBytes, st));
        // outside the dials the black background is the panel's dark 15, the plate is lit metal
        const y = ST.pixelsOf(ART, 'bgYk'), yp = ST.pixelsOf(ART, 'bgY'), at = (px, x, yy) => px[yy * 1920 + x];
        assert.strictEqual(at(y, 5, 5), 15);
        assert.ok(at(y, 610, 120) <= 16 && at(yp, 610, 120) > 60, 'between the dials: ' + at(y, 610, 120) + ' / ' + at(yp, 610, 120));
    }],
    ['Look > Style: BMW takes its own background pair and needles (handsB) and tints them in the shader; every style and background within the memory budget', () => {
        const b = ST.horologyStages(ART, cfg, 'plate', 'bmw')[0], bk = ST.horologyStages(ART, cfg, 'black', 'bmw')[0], w = ST.horologyStages(ART, cfg, 'plate', 'watch')[0];
        assert.deepStrictEqual(b.assets.map((a) => a.name), ['bgYb', 'bgCb', 'handsB', 'glyphs']);
        assert.deepStrictEqual(bk.assets.map((a) => a.name), ['bgYbk', 'bgCbk', 'handsB', 'glyphs']);
        assert.strictEqual(b.binds.u_hands, 'handsB');
        assert.ok(/const vec3 TINT = vec3\(2\.076/.test(b.fs) && /const vec3 TINT = vec3\(1\.0\)/.test(w.fs), 'the tint');
        assert.deepStrictEqual(ART.handsB.cells.map((c) => c.name), ART.hands.cells.map((c) => c.name));
        ST.STYLES.forEach((st) => ST.THEMES.forEach((th) => assert.ok(ST.memoryOf(ART, st, th) <= cfg.memoryBudgetBytes, st + ' ' + th)));
    }],
    ['Look > Style: Dark takes its own background pair, the BMW needles tinted red; its metal darker than the BMW plate', () => {
        const d = ST.horologyStages(ART, cfg, 'plate', 'dark')[0], dk = ST.horologyStages(ART, cfg, 'black', 'dark')[0];
        assert.deepStrictEqual(d.assets.map((a) => a.name), ['bgYd', 'bgCd', 'handsB', 'glyphs']);
        assert.deepStrictEqual(dk.assets.map((a) => a.name), ['bgYdk', 'bgCdk', 'handsB', 'glyphs']);
        assert.ok(/const vec3 TINT = vec3\(2\.412, 0\.3973/.test(d.fs), 'tinted red');
        assert.deepStrictEqual(ST.THEMES, ['watch', 'bmw', 'dark']);
        // the plate between the dials, and the black panel left at its 15
        const yd = ST.pixelsOf(ART, 'bgYd'), yb = ST.pixelsOf(ART, 'bgYb'), ydk = ST.pixelsOf(ART, 'bgYdk'), at = (px, x, y) => px[y * 1920 + x];
        assert.ok(at(yd, 610, 120) < at(yb, 610, 120) - 20, 'darker plate: ' + at(yd, 610, 120) + ' / ' + at(yb, 610, 120));
        assert.strictEqual(at(ydk, 5, 5), 15);
    }],
];
