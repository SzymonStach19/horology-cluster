'use strict';
/**
 * shader.js - the effect-layer fragment shaders (GLSL ES 1.00, idrive-apps PROTOCOL.md "Shaders") and their uniforms.
 * Each program stays within 16 uniform vectors (GLSL ES 1.00's minimum; the KOMBI's GPU is unknown):
 * test/szs_horology/shader_check.mjs compiles them and counts. Every shader multiplies its alpha by u_alive, the
 * dead-man value: 1 while shown (re-armed by a renderer animation, output.js), 0 while a stage is lifted but not shown.
 * The programs pick highp only where the GPU has it.
 *
 *   dialsFs(art)  the cover's one layer, opaque, the whole panel:
 *                 1 the static background: bgY (r8 1920 x 720, luma) and bgC (r8 960 x 720: Cb over Cr, each 960 x 360,
 *                   bilinear), BT.601 full range back to RGB
 *                 2 the live text: QUADS quads from the glyph atlas (u_q: the spot on the panel and the slot in the atlas;
 *                   x under 0: unused): 0-2 the speed digits, 3-6 the revs' digits, 7 the gear, 8 the drive mode; the size
 *                   is the class's slot (art.glyphs.slot s / g / m)
 *                 3 the layout (art.dials.lay): two centre dials side by side (speed left, revs right) at scale s, the
 *                   combo dials in the corners at scale k (left: oil and coolant, charge, fuel; right: power and e-motor)
 *                 4 the hands of the one dial the pixel is in (two at most): each a sprite flat at angle 0 in the hands
 *                   atlas (r luma x coverage, g coverage, b shadow), turned by its angle; the shadow first, offset in
 *                   screen space as the canvas art drew it; an angle under -50 (stages.NONE) draws no hand
 *                 5 the hub caps, drawn here so they sit over the hands
 *                 no output byte under 15 before brightness (a 0 is the LCD's lit backlight, KB-ANY-214)
 *                 GEAR_WIN left clear (alpha 0): BMW's own gear window (P R N D) shows through. Any app pixel over it
 *                 makes the KOMBI latch its safety black box right of the middle (1406..1597 x 342..419), as Cockpit+
 *                 found (Hyperionism/idrive7-cockpit-plus shared/visible.js: GEAR_WIN 1380..1460 x 656..720)
 *   knownFs()     the Safety page's KNOWN step: G's Dash's full-screen cluster test shape (one layer over the panel,
 *                 one r8 1024 x 576 asset): two procedural dials with live needles, the test card, an edge ruler
 *   FS_SOLID, FS_TEX   the test steps' plain bars and tint, and the IMAGE step's asset
 */
const PREC = ['#ifdef GL_FRAGMENT_PRECISION_HIGH', 'precision highp float;', '#else', 'precision mediump float;', '#endif'];
const f1 = (v) => (Math.round(v) === v ? v.toFixed(1) : String(Math.round(v * 1e4) / 1e4));
const v2 = (x, y) => 'vec2(' + f1(x) + ', ' + f1(y) + ')';
const v4 = (a) => 'vec4(' + a.map(f1).join(', ') + ')';
const QUADS = 9;
/** The quads' glyph classes in order: three speed digits, four revs digits, the gear, the drive mode. */
const QCLASS = ['s', 's', 's', 's', 's', 's', 's', 'g', 'm'];
/** The layout when there is no art (its shape only): see tools/horology-art/art.html LAY. */
const LAY0 = { s: 0.78, sp: [686, 395], rv: [1234, 395], k: 0.88, l: [206, 510], r: [1714, 510] };
/** BMW's gear window on the panel, kept clear: Cockpit+'s GEAR_WIN and the P box measured on the X5 (1404..1474 x
 * 642..681), joined, with 6 px around: [x0, y0, x1, y1]. */
const GEAR_WIN = [1374, 636, 1480, 720];
/** The steel gradient of the art's steel() as GLSL stops. */
const STEEL = [[0, '#f3f5f7'], [0.18, '#c3c8ce'], [0.42, '#8e959d'], [0.6, '#d9dde1'], [0.82, '#9aa1a9'], [1, '#e4e7ea']];
const rgb = (hex) => [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) / 255 * 10000) / 10000);
const v3 = (hex) => 'vec3(' + rgb(hex).map(f1).join(', ') + ')';
function steelFn() {
    const L = ['vec3 steel(float t) {', '    t = clamp(t, 0.0, 1.0);'];
    for (let i = 1; i < STEEL.length; i++) {
        const a = STEEL[i - 1], b = STEEL[i];
        L.push('    ' + (i < STEEL.length - 1 ? 'if (t < ' + f1(b[0]) + ') ' : '') + 'return mix(' + v3(a[1]) + ', ' + v3(b[1]) + ', (t - ' + f1(a[0]) + ') / ' + f1(b[0] - a[0]) + ');');
    }
    L.push('}');
    return L;
}

/**
 * The cover's layer. art: art.json ({ hands, handsB: { w, h, cells }, glyphs: { w, h }, dials }); theme 'bmw': the
 * orange-red needles (handsB's shapes, their luma tinted), 'dark': the same needles tinted red, else the steel hands. Without art (no art file) a
 * program of the same shape that draws nothing but the floor, so a build can still be checked.
 */
function dialsFs(art, theme) {
    const bmw = (theme === 'bmw' || theme === 'dark') && art && art.handsB;
    const A = bmw ? art.handsB : art && art.hands ? art.hands : { w: 1, h: 1, cells: [] }, Gl = art && art.glyphs ? art.glyphs : { w: 1, h: 1 };
    const D = art && art.dials && art.dials.lay ? art.dials : { CX: 960, CY: 345, LX: 382, LY: 432, RX: 1542, RY: 432, lay: LAY0 };
    const L = D.lay, slot = (k) => (art && art.glyphs && art.glyphs.slot && art.glyphs.slot[k]) || { w: 0, h: 0 };
    const cell = (n) => A.cells.filter((c) => c.name === n)[0] || { x: 0, y: 0, w: 0, h: 0, ox: 0, oy: 0, off: [0, 0] };
    // a hand: the pivot, its angle, its sprite cell (x, y, w, h) and the pivot in it, its shadow's offset
    const hand = (pv, a, n) => {
        const c = cell(n);
        return '    col = hand(col, q, ' + pv + ', ' + a + ', ' + v4([c.x, c.y, c.w, c.h]) + ', ' + v2(c.ox, c.oy) + ', ' + v2(c.off[0], c.off[1]) + ');';
    };
    // the sub-dials' pivots: drawn at LX,LY + these, the combo placed at L.l scaled k
    const S = [[-82, -50], [82, -50], [0, 92]].map((o) => [L.l[0] + o[0] * L.k, L.l[1] + o[1] * L.k]);
    const ks = (v) => f1(v * L.s), kk = (v) => f1(v * L.k);
    const quads = QCLASS.map((k, i) => {
        const z = slot(k);
        return '    a = max(a, glyph(q, u_q[' + i + '], ' + v2(z.w, z.h) + '));';
    });
    return PREC.concat([
        'varying vec2 v_uv;',
        'uniform sampler2D u_y;       // r8 1920 x 720: the background\'s luma',
        'uniform sampler2D u_c;       // r8 960 x 720 bilinear: Cb (top half) over Cr (bottom half), half resolution',
        'uniform sampler2D u_hands;   // rgba8 bilinear: the hands at angle 0 (r luma x coverage, g coverage, b shadow)',
        'uniform sampler2D u_glyphs;  // r8: the speed digits and the gear labels',
        'uniform vec4 u_a0;           // angles (rad): speed, revs, power, e-motor; under -50: no hand',
        'uniform vec4 u_a1;           // angles (rad): oil, coolant, charge, fuel',
        'uniform vec4 u_q[' + QUADS + '];     // glyph quads: x, y on the panel, x, y in the glyph atlas (px); x under 0: unused',
        'uniform vec4 u_misc;         // brightness, 0, 0, 0',
        'uniform float u_alive;',
        'const vec2 HA = ' + v2(A.w, A.h) + ';',
        'const vec2 GA = ' + v2(Gl.w, Gl.h) + ';',
        // the hands' colour: their luma times this (BMW: #ff4a1c over its own luma, so a mid-grey hand comes out that orange-red)
        'const vec3 TINT = ' + (!bmw ? 'vec3(1.0)' : theme === 'dark' ? 'vec3(2.412, 0.3973, 0.3973)' : 'vec3(2.076, 0.6026, 0.228)') + ';',
    ]).concat(steelFn()).concat([
        'float aa(float d) { return clamp(d + 0.5, 0.0, 1.0); }',
        'vec3 bg(vec2 q) {',
        '    float y = texture2D(u_y, (floor(q) + 0.5) / vec2(1920.0, 720.0)).r;',
        '    vec2 h = q * 0.5 / vec2(960.0, 720.0);',
        '    h.y = clamp(h.y, 0.5 / 720.0, 0.5 - 0.5 / 720.0);',
        '    float cb = texture2D(u_c, h).r - 0.502, cr = texture2D(u_c, h + vec2(0.0, 0.5)).r - 0.502;',
        '    return clamp(vec3(y + 1.402 * cr, y - 0.344136 * cb - 0.714136 * cr, y + 1.772 * cb), 0.0, 1.0);',
        '}',
        '// one hand: its shadow (offset in screen space), then the hand, both from its sprite turned by a',
        'vec3 hand(vec3 col, vec2 q, vec2 pv, float a, vec4 cl, vec2 o, vec2 off) {',
        '    if (a < -50.0) return col;',
        '    float c = cos(a), s = sin(a);',
        '    vec2 d = q - pv - off;',
        '    vec2 l = vec2(c * d.x + s * d.y, c * d.y - s * d.x) + o;',
        '    if (l.x > 0.0 && l.y > 0.0 && l.x < cl.z && l.y < cl.w) col *= 1.0 - texture2D(u_hands, (cl.xy + l) / HA).b;',
        '    d = q - pv;',
        '    l = vec2(c * d.x + s * d.y, c * d.y - s * d.x) + o;',
        '    if (l.x > 0.0 && l.y > 0.0 && l.x < cl.z && l.y < cl.w) { vec4 t = texture2D(u_hands, (cl.xy + l) / HA); col = clamp(col * (1.0 - t.g) + t.r * TINT, 0.0, 1.0); }',
        '    return col;',
        '}',
        '// a steel hub cap: the steel disc (its gradient corner to corner), a dark rim line, a dark disc and a light pin',
        'vec3 hub(vec3 col, vec2 q, vec2 pv, float r, float ri, float rc) {',
        '    vec2 d = q - pv;',
        '    float l = length(d);',
        '    if (l > r + 1.0) return col;',
        '    col = mix(col, steel((d.x + d.y + 2.0 * r) / (4.0 * r)), aa(r - l));',
        '    col = mix(col, vec3(0.0), 0.5 * aa(0.5 - abs(l - r + 0.5)));',
        '    col = mix(col, ' + v3('#1c1f22') + ', aa(ri - l));',
        '    return mix(col, ' + v3('#c9ced3') + ', aa(rc - l));',
        '}',
        '// a sub-dial hub: a dark disc lit from above and a grey pin (the combo\'s scale)',
        'vec3 subHub(vec3 col, vec2 q, vec2 pv) {',
        '    vec2 d = q - pv;',
        '    float l = length(d);',
        '    col = mix(col, mix(' + v3('#5a6066') + ', ' + v3('#25282c') + ', clamp((d.y + ' + kk(6.5) + ') / ' + kk(13) + ', 0.0, 1.0)), aa(' + kk(6.5) + ' - l));',
        '    return mix(col, ' + v3('#9aa1a8') + ', aa(' + kk(2.6) + ' - l));',
        '}',
        '// one glyph quad: its slot (size z) copied 1:1 from the atlas',
        'float glyph(vec2 q, vec4 g, vec2 z) {',
        '    if (g.x < 0.0 || q.x < g.x || q.y < g.y || q.x >= g.x + z.x || q.y >= g.y + z.y) return 0.0;',
        '    return texture2D(u_glyphs, (g.zw + floor(q - g.xy) + 0.5) / GA).r;',
        '}',
        'void main() {',
        '    vec2 q = v_uv * vec2(1920.0, 720.0);',
        '    vec3 col = bg(q);',
        '    float a = 0.0;',
    ]).concat(quads).concat([
        '    col = mix(col, ' + v3('#e9ecef') + ', a);',
        '    vec2 SP = ' + v2(L.sp[0], L.sp[1]) + ', RV = ' + v2(L.rv[0], L.rv[1]) + ', R = ' + v2(L.r[0], L.r[1]) + ';',
        '    if (distance(q, SP) < ' + ks(330) + ') {',
        hand('SP', 'u_a0.x', 'bigC'),
        '        col = hub(col, q, SP, ' + ks(22) + ', ' + ks(12.5) + ', ' + ks(6) + ');',
        '    } else if (distance(q, RV) < ' + ks(330) + ') {',
        hand('RV', 'u_a0.y', 'bigC'),
        '        col = hub(col, q, RV, ' + ks(22) + ', ' + ks(12.5) + ', ' + ks(6) + ');',
        '    } else if (distance(q, R) < ' + kk(215) + ') {',
        hand('R', 'u_a0.w', 'emotorR'),
        hand('R', 'u_a0.z', 'powerR'),
        '        col = hub(col, q, R, ' + kk(15) + ', ' + kk(8.5) + ', ' + kk(4) + ');',
        '    } else {',
        '        vec2 T = ' + v2(S[0][0], S[0][1]) + ', B = ' + v2(S[1][0], S[1][1]) + ', F = ' + v2(S[2][0], S[2][1]) + ';',
        '        if (distance(q, T) < ' + kk(72) + ') {',
        hand('T', 'u_a1.x', 'sub'),
        hand('T', 'u_a1.y', 'sub'),
        '            col = subHub(col, q, T);',
        '        } else if (distance(q, B) < ' + kk(72) + ') {',
        hand('B', 'u_a1.z', 'sub'),
        '            col = subHub(col, q, B);',
        '        } else if (distance(q, F) < ' + kk(72) + ') {',
        hand('F', 'u_a1.w', 'sub'),
        '            col = subHub(col, q, F);',
        '        }',
        '    }',
        '    col = max(col * u_misc.x, vec3(15.0 / 255.0));',
        '    // BMW\'s gear window stays clear, or the KOMBI latches its black box (GEAR_WIN)',
        '    float clear = q.x >= ' + f1(GEAR_WIN[0]) + ' && q.x < ' + f1(GEAR_WIN[2]) + ' && q.y >= ' + f1(GEAR_WIN[1]) + ' && q.y < ' + f1(GEAR_WIN[3]) + ' ? 0.0 : 1.0;',
        '    gl_FragColor = vec4(col, u_alive * clear);',
        '}',
    ]).join('\n');
}

function knownFs() {
    return PREC.concat([
        'varying vec2 v_uv;',
        'uniform sampler2D u_lab;   // r8 1024 x 576, bilinear: the test card',
        'uniform vec4 u_val;        // speed mph, rpm / 1000, 0, 0 (-1: no needle)',
        'uniform float u_alive;',
        'float aa(float d) { return clamp(d + 0.5, 0.0, 1.0); }',
        'vec2 dirOf(float a) { return vec2(sin(a), -cos(a)); }',
        '// one edge ruler: a 2 px tick every 40 px along the edge (36 px long every 200 px, else 12), at depth d from it',
        'float ticks(float along, float d) { return (1.0 - step(2.0, mod(along + 1.0, 40.0))) * (1.0 - step(mod(along + 1.0, 200.0) < 2.0 ? 36.0 : 12.0, d)); }',
        'vec3 dial(vec3 col, vec2 q, vec2 c, float vmax, float val) {',
        '    vec2 p = q - c; float r = length(p);',
        '    if (r > 262.0) return col;',
        '    col = mix(vec3(0.06, 0.064, 0.072), vec3(0.018, 0.019, 0.022), r / 262.0);',
        '    col = mix(col, vec3(0.72, 0.74, 0.78), aa(2.0 - abs(r - 252.0)));',
        '    float a = atan(p.x, -p.y), t = (a + 2.1817) / 4.3634, n = clamp(floor(t * 32.0 + 0.5), 0.0, 32.0);',
        '    vec2 d = dirOf(-2.1817 + n / 32.0 * 4.3634);',
        '    float al = dot(p, d), pe = abs(dot(p, vec2(-d.y, d.x))), maj = 1.0 - step(0.5, mod(n, 4.0));',
        '    col = mix(col, vec3(0.94, 0.95, 0.96), aa((maj > 0.5 ? 3.0 : 1.5) - pe) * aa(al - (maj > 0.5 ? 196.0 : 214.0)) * aa(232.0 - al));',
        '    if (val >= 0.0) {',
        '        vec2 nd = dirOf(-2.1817 + clamp(val / vmax, 0.0, 1.02) * 4.3634);',
        '        float nl = dot(p, nd), np = abs(dot(p, vec2(-nd.y, nd.x)));',
        '        col = mix(col, vec3(1.0, 0.27, 0.07), aa(mix(6.0, 1.6, clamp(nl / 228.0, 0.0, 1.0)) - np) * aa(nl + 30.0) * aa(228.0 - nl));',
        '    }',
        '    if (r < 26.0) col = mix(col, vec3(0.16, 0.16, 0.17), aa(26.0 - r));',
        '    return col;',
        '}',
        'void main() {',
        '    vec2 q = v_uv * vec2(1920.0, 720.0);',
        '    vec3 col = vec3(0.012, 0.013, 0.016);',
        '    col = dial(col, q, vec2(340.0, 360.0), 160.0, u_val.x);',
        '    col = dial(col, q, vec2(1580.0, 360.0), 8.0, u_val.y);',
        '    vec2 u = (q - vec2(640.0, 180.0)) / vec2(640.0, 360.0);',
        '    if (u.x >= 0.0 && u.x <= 1.0 && u.y >= 0.0 && u.y <= 1.0) col = mix(col, vec3(0.28, 0.62, 1.0), texture2D(u_lab, u).r);',
        '    float dy = min(q.y, 720.0 - q.y), dx = min(q.x, 1920.0 - q.x);',
        '    float rule = max(1.0 - step(2.0, min(dx, dy)), max(ticks(q.x, dy), ticks(q.y, dx)));',
        '    col = mix(col, vec3(0.94, 0.95, 0.96), rule);',
        '    gl_FragColor = vec4(col, clamp(u_alive, 0.0, 1.0));',
        '}',
    ]).join('\n');
}

const FS_SOLID = [
    'precision mediump float;',
    'varying vec2 v_uv;',
    'uniform vec4 u_color;',
    'uniform float u_alive;',
    'void main() { gl_FragColor = vec4(u_color.rgb, u_color.a * u_alive); }',
].join('\n');

/** The IMAGE step's asset half: one rgba asset times a tint and a brightness. */
const FS_TEX = [
    'precision mediump float;',
    'varying vec2 v_uv;',
    'uniform sampler2D u_tex;',
    'uniform vec4 u_tint;       // rgb x, alpha x (0 hides it)',
    'uniform float u_bright;',
    'uniform float u_alive;',
    'void main() {',
    '    vec4 c = texture2D(u_tex, v_uv);',
    '    gl_FragColor = vec4(c.rgb * u_tint.rgb * u_bright, c.a * u_tint.a * u_alive);',
    '}',
].join('\n');


module.exports = { dialsFs, knownFs, FS_SOLID, FS_TEX, QUADS, QCLASS, PREC, rgb, GEAR_WIN };
