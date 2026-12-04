'use strict';
/* app.json against config.js and main.js; art/art.json (v1): every item decodes to w x h x bytes, the layer's renderer
 * memory within the budget, the hand sprites and glyph cells inside their atlases; the shaders: u_alive in each, the
 * stage binds exactly the samplers its shader has; the art generator is in the repo and names no other brand. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const APP = path.join(__dirname, '..', '..', 'apps', 'szs_horology');
const ROOT = path.join(__dirname, '..', '..');
const SPEC = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const ART = JSON.parse(fs.readFileSync(path.join(APP, 'art', 'art.json'), 'utf8'));
const cfg = require('../../apps/szs_horology/config');
const S = require('../../apps/szs_horology/shader');
const ST = require('../../apps/szs_horology/stages');
const item = (k) => SPEC.settings.filter((s) => s.key === k)[0];

module.exports = [
    ['app.json: the Safety settings: BMW popups (Use if sent by default, Require, Ignore), drop if no drive mode (off), the speed timeout within config\'s bounds', () => {
        assert.deepStrictEqual([item('popupGuard').default, item('popupGuard').options.map((o) => o[0])], ['auto', ['auto', 'require', 'ignore']]);
        assert.deepStrictEqual([item('modeMissingDrop').type, item('modeMissingDrop').default], ['bool', false]);
        const st = item('speedStaleMs'), Sf = cfg.safety;
        assert.strictEqual(st.default, Sf.speedStaleMs);
        assert.deepStrictEqual([st.steps[0], st.steps[st.steps.length - 1]], [Sf.speedStaleMinMs, Sf.speedStaleMaxMs]);
        assert.ok(st.steps.every((x, i) => x >= Sf.speedStaleMinMs && x <= Sf.speedStaleMaxMs && (!i || x > st.steps[i - 1])), 'steps inside the bounds, rising');
        assert.ok(st.steps.every((x) => typeof st.labels[String(x)] === 'string'), 'every step has a label');
    }],
    ['app.json: id, title, version, its own logging id; installs with the cover off, Sport and above; no M view, unit or tach settings', () => {
        assert.deepStrictEqual([SPEC.id, SPEC.title, SPEC.version, SPEC.loggingId], ['szs_horology', 'Horology Cluster', '0.2.3', 'OAHC']);
        assert.ok(['OAT0', 'OAEG', 'OAEQ', 'OAH7'].indexOf(SPEC.loggingId) < 0, 'not a sibling app\'s logging id');
        assert.strictEqual(item('coverOn').default, false);
        assert.strictEqual(item('whenToShow').default, 'sport');
        ['view', 'mBadge', 'units', 'tachLead', 'hybridTach', 'leftPanel', 'swapSides', 'coverSlats'].forEach((k) => assert.ok(!item(k), k));
        assert.ok(item('bright').steps.indexOf(item('bright').default) >= 0);
        assert.deepStrictEqual(SPEC.screens[0].buttons.map((b) => b[0]), ['BTN_COVER', 'BTN_ALL'], 'no BTN_SETTINGS (the kit would add a sixth tab)');
        assert.deepStrictEqual(SPEC.settings.filter((s) => s.reset).map((s) => s.key), []);
    }],
    ['every interface main.js reads is in app.json signals; speed has a getter', () => {
        const ifaces = Object.keys(SPEC.signals);
        const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
        (main.match(/'de\.bmw\.[A-Za-z0-9_.]+'/g) || []).forEach((q) => assert.ok(ifaces.indexOf(q.slice(1, -1)) >= 0, q));
        assert.strictEqual(SPEC.signals['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2, 'rs', 'speed has a getter (polled)');
    }],
    ['art.json v1: every item decodes to w x h x bpp; the layer takes under its budget of the renderer\'s 16 MiB', () => {
        assert.strictEqual(ART.v, 1);
        assert.deepStrictEqual(ART.items.map((i) => i.name), ST.ART_ITEMS);
        ART.items.forEach((it) => {
            const px = zlib.inflateRawSync(Buffer.from(it.data, 'base64'));
            assert.strictEqual(px.length, it.w * it.h * (it.format === 'r8' ? 1 : 4), it.name);
            assert.strictEqual(it.bytes, px.length, it.name);
        });
        assert.ok(ST.memoryOf(ART) <= cfg.memoryBudgetBytes, ST.memoryOf(ART) + ' > ' + cfg.memoryBudgetBytes);
    }],
    ['hand sprites: the four hands (one for both centre dials), each cell inside the atlas, its pivot inside its cell, drawn (coverage) and with a shadow', () => {
        const A = ART.hands, px = ST.pixelsOf(ART, 'hands');
        assert.deepStrictEqual(A.cells.map((c) => c.name), ['bigC', 'powerR', 'emotorR', 'sub']);
        A.cells.forEach((c) => {
            assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= A.w && c.y + c.h <= A.h, c.name + ' inside');
            assert.ok(c.ox > 0 && c.ox < c.w && c.oy > 0 && c.oy < c.h, c.name + ' pivot');
            let cov = 0, sh = 0;
            for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) { const o = (y * A.w + x) * 4; if (px[o + 1] > 128) cov++; if (px[o + 2] > 40) sh++; }
            assert.ok(cov > 100 && sh > cov, c.name + ': ' + cov + ' covered, ' + sh + ' shadowed');
            // the hand points right from its pivot: covered pixels right of it, along the pivot's row
            const o = ((c.y + Math.floor(c.oy)) * A.w + c.x + c.ox + 30) * 4;
            assert.ok(px[o + 1] > 128, c.name + ': covered 30 px right of the pivot');
        });
    }],
    ['glyphs: the digits 0-9 and a dash, every gear label, every drive-mode word; each slot inside the atlas and lit', () => {
        const G = ART.glyphs, px = ST.pixelsOf(ART, 'glyphs');
        '0123456789-'.split('').forEach((d) => assert.ok(G.cells['s' + d], 's' + d));
        ['P', 'R', 'N', 'D', '-'].concat([1, 2, 3, 4, 5, 6, 7, 8].map((g) => 'D' + g)).forEach((g) => assert.ok(G.cells['g' + g], 'g' + g));
        ['comfort', 'sport', 'sportplus', 'sportind'].forEach((m) => assert.ok(G.cells['m' + m], 'm' + m));
        Object.keys(G.cells).forEach((k) => {
            const z = G.slot[k[0]], c = { x: G.cells[k].x, y: G.cells[k].y, w: z.w, h: z.h };
            assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= G.w && c.y + c.h <= G.h, k + ' inside');
            let lit = 0;
            for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) if (px[y * G.w + x] > 128) lit++;
            assert.ok(lit > 10, k + ': ' + lit + ' lit');
        });
    }],
    ['shaders: every program declares u_alive and multiplies its alpha by it; the stage binds exactly the samplers its shader has; at most QUADS quads', () => {
        const stages = ST.horologyStages(ART, cfg).concat(ST.knownStages(() => Buffer.alloc(1), cfg));
        stages.map((s) => s.fs).concat([S.FS_SOLID, S.FS_TEX]).forEach((fs1) => {
            assert.ok(/uniform float u_alive;/.test(fs1) && /u_alive/.test(fs1.split('uniform float u_alive;')[1]), 'u_alive used');
        });
        stages.forEach((s) => {
            const samplers = (s.fs.match(/uniform sampler2D (\w+)/g) || []).map((x) => x.split(' ')[2]).sort();
            assert.deepStrictEqual(Object.keys(s.binds).sort(), samplers, s.name);
            Object.keys(s.binds).forEach((k) => assert.ok(s.assets.some((a) => a.name === s.binds[k]), s.name + ' ' + k));
        });
        assert.ok(/uniform vec4 u_q\[9\]/.test(ST.horologyStages(ART, cfg)[0].fs));
    }],
    ['the emulator hook: only main.js reads HOROLOGY_* env vars, emufeed.js loaded only when HOROLOGY_EMU_FEED is set', () => {
        fs.readdirSync(APP).filter((f) => /\.js$/.test(f) && f !== 'cluster_render_client.js').forEach((f) => {
            const src = fs.readFileSync(path.join(APP, f), 'utf8'), envs = src.match(/process\.env\.[A-Z_]+/g) || [];
            envs.forEach((e) => assert.ok(f === 'main.js' && (e === 'process.env.HOROLOGY_CR_SOCKET' || e === 'process.env.HOROLOGY_EMU_FEED'), f + ': ' + e));
        });
        assert.ok(/if \(process\.env\.HOROLOGY_EMU_FEED\) require\('\.\/emufeed'\)/.test(fs.readFileSync(path.join(APP, 'main.js'), 'utf8')));
    }],
    ['the art generator is in the repo; no other maker\'s name or mark anywhere in the app, the tools or the art page', () => {
        assert.ok(fs.existsSync(path.join(ROOT, 'tools/horology-art/art.html')) && fs.existsSync(path.join(ROOT, 'tools/horology-art/make-art.mjs')));
        // the words are stored encoded so this file does not name them either
        const words = new RegExp(['YnVnYXR0aQ==', 'dG91cmJpbGxvbg==', 'cm91bmRlbA==', 'ZW1ibGVt'].map((x) => Buffer.from(x, 'base64').toString()).join('|'), 'i');
        const walk = (d) => fs.readdirSync(d).forEach((f) => {
            const p = path.join(d, f);
            if (fs.statSync(p).isDirectory()) { if (f !== 'out') walk(p); return; }
            if (/\.(js|mjs|html|json|md|sh)$/.test(f)) assert.ok(!words.test(fs.readFileSync(p, 'utf8')), p);
        });
        walk(path.join(ROOT, 'apps')); walk(path.join(ROOT, 'tools')); walk(path.join(ROOT, 'test'));
    }],
];
