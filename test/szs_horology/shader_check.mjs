// Compiles every Horology Cluster shader in headless WebGL1 (swiftshader, GLSL ES 1.00 as on the KOMBI), counts each
// program's uniform vectors (16 at most: the minimum GLSL ES 1.00 guarantees) and samplers (8 at most), then draws the
// cover's layer with the real art (art/art.json) through the same renderer stand-in the emulator uses (crdraw.js):
// the background comes back from luma + chroma, the hands follow their angles and vanish without a value, the speed
// digits and the gear show, nothing is under 15, nothing at all once u_alive is 0 (the dead-man value); and the KNOWN
// step's test card. Writes the drawn layer to test/szs_horology/out/dials.png. Exit 1 on failure.
//   PLAYWRIGHT=<playwright index.mjs> node test/szs_horology/shader_check.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { launch } from './composite.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const APP = path.join(here, '../../apps/szs_horology');
const S = require(path.join(APP, 'shader.js'));
const ST = require(path.join(APP, 'stages.js'));
const cfg = require(path.join(APP, 'config.js'));
const ART = JSON.parse(fs.readFileSync(path.join(APP, 'art/art.json'), 'utf8'));
const failures = [];
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failures.push(what); };

const STG = ST.horologyStages(ART, cfg)[0], STGK = ST.horologyStages(ART, cfg, 'black')[0], STGB = ST.horologyStages(ART, cfg, 'plate', 'bmw')[0], STGD = ST.horologyStages(ART, cfg, 'plate', 'dark')[0];
const PROGRAMS = { dials: STG.fs, known: S.knownFs(), FS_SOLID: S.FS_SOLID, FS_TEX: S.FS_TEX };
const browser = await launch();
try {
    const page = await browser.newPage();
    await page.setContent('<canvas id="c" width="1920" height="720"></canvas>');
    await page.addScriptTag({ path: path.join(here, 'crdraw.js') });
    const counts = await page.evaluate((progs) => {
        const gl = document.createElement('canvas').getContext('webgl'), out = {};
        const VS = 'attribute vec2 a_position; varying vec2 v_uv; void main() { v_uv = a_position; gl_Position = vec4(a_position, 0.0, 1.0); }';
        const W = { [gl.FLOAT]: 1, [gl.FLOAT_VEC2]: 1, [gl.FLOAT_VEC3]: 1, [gl.FLOAT_VEC4]: 1, [gl.FLOAT_MAT4]: 4, [gl.INT]: 1, [gl.BOOL]: 1 };
        for (const name of Object.keys(progs)) {
            const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); return [s, gl.getShaderParameter(s, gl.COMPILE_STATUS), gl.getShaderInfoLog(s)]; };
            const v = sh(gl.VERTEX_SHADER, VS), f = sh(gl.FRAGMENT_SHADER, progs[name]);
            if (!f[1]) { out[name] = { error: f[2] }; continue; }
            const p = gl.createProgram(); gl.attachShader(p, v[0]); gl.attachShader(p, f[0]); gl.linkProgram(p);
            let vec = 0, samplers = 0;
            for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
                const u = gl.getActiveUniform(p, i);
                if (u.type === gl.SAMPLER_2D) samplers++; else vec += (W[u.type] || 1) * u.size;
            }
            out[name] = { linked: gl.getProgramParameter(p, gl.LINK_STATUS), vec, samplers };
        }
        return out;
    }, PROGRAMS);
    for (const [n, c] of Object.entries(counts)) {
        check(!c.error && c.linked, n + ' compiles and links' + (c.error ? ': ' + c.error : ''));
        check(c.vec <= 16 && c.samplers <= 8, n + ': ' + c.vec + ' uniform vectors (16 at most), ' + c.samplers + ' samplers (8 at most)');
    }

    // the real art, uploaded once
    const assets = STG.assets.concat(STGK.assets.slice(0, 2), STGB.assets.slice(0, 3), STGD.assets.slice(0, 2)).map((a) => ({ key: a.name, format: a.format, w: a.w, h: a.h, sampling: a.sampling, b64: zlib.deflateRawSync(a.px()).toString('base64') }));
    await page.evaluate(async (list) => {
        window.__cr = window.CRDraw.create(document.getElementById('c'));
        const inflate = async (b64) => {
            const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const s = new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return new Uint8Array(await new Response(s).arrayBuffer());
        };
        for (const a of list) window.__cr.putAsset(a.key, 1, a, await inflate(a.b64));
    }, assets);
    const layer = (f, alive, stg) => ({ kind: 'effect', x: 0, y: 0, w: 1920, h: 720, fs: (stg || STG).fs, binds: Object.keys((stg || STG).binds).map((k) => [k, (stg || STG).binds[k]]),
        uniforms: (stg || STG).live(f).map((u) => [u[0], u[1], u[2] && u[2].type]).concat([['u_alive', [alive]]]) });
    const probe = (list, pts, png) => page.evaluate((x) => {
        const cr = window.__cr;
        cr.draw(x.list, 1920, 720);
        const gl = cr.gl, out = [];
        for (const p of x.pts) { const px = new Uint8Array(4); gl.readPixels(p[0], 720 - 1 - p[1], 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); out.push(Array.from(px)); }
        return { out, errors: cr.errors, png: x.png ? document.getElementById('c').toDataURL('image/png') : null };
    }, { list, pts, png });

    const DEMO = { speed: 214, rpm: 7300, gear: 'D3', oil: 102, coolant: 84, charge: 58, fuel: 41, power: 175, emotor: 12, level: 1 };
    const D = ART.dials, at = (cx, cy, a, r) => [Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r)];
    const A = ST.angles(DEMO);
    // spots on the hands' shafts (away from the hubs), and the same spots with no values
    const spots = [at(D.CX, D.CY, A.a0[0], 150), at(D.CX, D.CY, A.a0[1], 130), at(D.RX, D.RY, A.a0[2], 140), at(D.LX + 82, D.LY - 50, A.a1[2], 35)];
    const bgY = ST.pixelsOf(ART, 'bgY');
    let r = await probe([layer(DEMO, 1)], spots.concat([[D.CX, D.CY], [5, 5], [960, 700]]), true);
    check(!r.errors.length, 'dials: drawn without shader errors' + (r.errors.length ? ': ' + r.errors.join(' | ') : ''));
    fs.mkdirSync(path.join(here, 'out'), { recursive: true });
    fs.writeFileSync(path.join(here, 'out/dials.png'), Buffer.from(r.png.split(',')[1], 'base64'));
    const lum = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
    spots.forEach((p, i) => check(lum(r.out[i]) > 150, 'dials: hand ' + ['speed', 'revs', 'power', 'charge'][i] + ' drawn bright at ' + p + ' (' + r.out[i].slice(0, 3) + ')'));
    check(lum(r.out[4]) > 150, 'dials: the centre hub cap is steel (' + r.out[4].slice(0, 3) + ')');
    check(r.out.every((p) => p.slice(0, 3).every((v) => v >= 15) && p[3] === 255), 'dials: opaque and never under 15');
    const none = await probe([layer({ level: 1 }, 1)], spots);
    none.out.forEach((p, i) => {
        const y = bgY[spots[i][1] * 1920 + spots[i][0]];
        check(Math.abs(lum(p) - Math.max(15, y)) <= 6, 'dials: no value, no hand ' + ['speed', 'revs', 'power', 'charge'][i] + ': the background (luma ' + y + ') shows (' + p.slice(0, 3) + ')');
    });
    // colour: the orange 7 on the chapter ring keeps its hue through the chroma map
    const sev = at(D.CX, D.CY, (135 + 270 * 7 / 8) * Math.PI / 180, 164.5);
    const pts = [];
    for (let dy = -8; dy <= 8; dy += 2) for (let dx = -6; dx <= 6; dx += 2) pts.push([sev[0] + dx, sev[1] + dy]);
    r = await probe([layer({ level: 1 }, 1)], pts);
    const orange = r.out.filter((p) => p[0] > p[2] + 80 && p[0] > p[1] + 30).length;
    check(orange >= 3, 'dials: the orange 7 on the revs ring is orange (' + orange + ' of ' + pts.length + ' probes)');
    // the speed digits and the gear: quads lit where the glyphs are
    const q = ST.textQuads(ART.glyphs, DEMO);
    check(q.length === 4, 'dials: 3 speed digits and the gear as 4 quads (' + q.length + ')');
    const lit = async (f) => {
        const qs = ST.textQuads(ART.glyphs, f), p2 = [];
        qs.forEach((x) => { for (let yy = x.dst[1]; yy < x.dst[1] + x.dst[3]; yy += 2) for (let xx = x.dst[0]; xx < x.dst[0] + x.dst[2]; xx += 2) p2.push([xx, yy]); });
        const rr = await probe([layer(f, 1)], p2);
        return rr.out.filter((p) => lum(p) > 200).length;
    };
    check(await lit(DEMO) > 40, 'dials: the speed digits and the gear light up');
    check(await lit({ level: 1 }) > 5, 'dials: no speed shows dashes');
    r = await probe([layer(DEMO, 1)].map((l) => Object.assign(l, { uniforms: l.uniforms.map((u) => (u[0] === 'u_misc' ? ['u_misc', [0.2, 0, 0, 0]] : u)) })), [spots[0]]);
    check(lum(r.out[0]) < 60 && lum(r.out[0]) >= 14, 'dials: brightness 20 % dims the hands (' + r.out[0].slice(0, 3) + ')');
    // Look > Background: Black: the same hands, the panel's dark 15 between the dials
    r = await probe([layer(DEMO, 1, STGK)], spots.concat([[5, 5], [610, 120]]), true);
    fs.writeFileSync(path.join(here, 'out/dials-black.png'), Buffer.from(r.png.split(',')[1], 'base64'));
    check(spots.every((p, i) => lum(r.out[i]) > 150), 'black: every hand drawn bright');
    check([4, 5].every((i) => r.out[i].slice(0, 3).every((v) => v >= 14 && v <= 18)), 'black: dark 15 between the dials (' + r.out[4].slice(0, 3) + ' / ' + r.out[5].slice(0, 3) + ')');
    // Look > Style: BMW: the needles come out orange-red, bright, from the same angles; no value, no needle
    {
        const A2 = ST.angles(DEMO), sp2 = [at(D.CX, D.CY, A2.a0[0], 150), at(D.CX, D.CY, A2.a0[1], 130), at(D.RX, D.RY, A2.a0[2], 140), at(D.LX + 82, D.LY - 50, A2.a1[2], 35)];
        const rb = await probe([layer(DEMO, 1, STGB)], sp2, true);
        fs.writeFileSync(path.join(here, 'out/dials-bmw.png'), Buffer.from(rb.png.split(',')[1], 'base64'));
        check(!rb.errors.length, 'bmw: drawn without shader errors' + (rb.errors.length ? ': ' + rb.errors.join(' | ') : ''));
        rb.out.forEach((p, i) => check(p[0] > 180 && p[0] > p[1] + 80 && p[0] > p[2] + 100, 'bmw: needle ' + ['speed', 'revs', 'power', 'charge'][i] + ' orange-red (' + p.slice(0, 3) + ')'));
        const rn = await probe([layer({ level: 1 }, 1, STGB)], sp2);
        check(rn.out.every((p) => !(p[0] > 180 && p[0] > p[1] + 80)), 'bmw: no value, no needle');
        // Look > Style: Dark: the same needles, red (green and blue alike, both low)
        const rd = await probe([layer(DEMO, 1, STGD)], sp2, true);
        fs.writeFileSync(path.join(here, 'out/dials-dark.png'), Buffer.from(rd.png.split(',')[1], 'base64'));
        check(!rd.errors.length, 'dark: drawn without shader errors' + (rd.errors.length ? ': ' + rd.errors.join(' | ') : ''));
        rd.out.forEach((p, i) => check(p[0] > 180 && p[1] < 110 && Math.abs(p[1] - p[2]) < 25, 'dark: needle ' + ['speed', 'revs', 'power', 'charge'][i] + ' red (' + p.slice(0, 3) + ')'));
    }
    r = await probe([layer(DEMO, 0)], spots.concat([[5, 5]]));
    check(r.out.every((p) => p[0] + p[1] + p[2] === 0), 'dials: u_alive 0 draws nothing (' + JSON.stringify(r.out[0]) + ')');

    // the KNOWN step: the card (all 255) in the middle, a dial's rim, nothing at u_alive 0
    const K = ST.knownStages(() => null, cfg)[0];
    const known = (alive) => ({ kind: 'effect', x: 0, y: 0, w: 1920, h: 720, fs: K.fs, binds: [['u_lab', 'card']], uniforms: [['u_val', [30, 2, 0, 0]], ['u_alive', [alive]]] });
    await page.evaluate(() => { const u = new Uint8Array(1024 * 576).fill(255); window.__cr.putAsset('card', 1, { format: 'r8', w: 1024, h: 576, sampling: 'bilinear' }, u); });
    r = await probe([known(1)], [[960, 360], [340, 360 - 252], [100, 100]]);
    check(Math.abs(r.out[0][0] - 71) <= 4 && Math.abs(r.out[0][2] - 255) <= 2, 'known: the test card in the middle (' + r.out[0].slice(0, 3) + ')');
    check(r.out[1][0] > 150, 'known: the left dial\'s rim (' + r.out[1].slice(0, 3) + ')');
    check(r.out[2][3] === 255 && r.out[2][0] < 10, 'known: opaque dark panel elsewhere (' + r.out[2] + ')');
    r = await probe([known(0)], [[960, 360], [340, 108]]);
    check(r.out.every((p) => p[0] + p[1] + p[2] === 0), 'known: u_alive 0 draws nothing');
} finally {
    await browser.close();
}
console.log(failures.length ? failures.length + ' FAILED' : 'all shader checks passed');
process.exit(failures.length ? 1 : 0);
