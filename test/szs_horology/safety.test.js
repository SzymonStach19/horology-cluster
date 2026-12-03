'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSafety } = require('../../apps/szs_horology/safety');
const cfg = require('../../apps/szs_horology/config');

function make() {
    const lines = [];
    let t = 0;
    const s = createSafety({ cfg, log: { error: (m) => lines.push(m), info: () => {}, warn: () => {} }, now: () => t });
    return { s, lines, at: (ms) => { t = ms; } };
}
const boom = () => { throw new Error('boom'); };

module.exports = [
    ['guard swallows a throw and returns undefined; passes values and this through', () => {
        const { s, lines } = make();
        assert.strictEqual(s.guard('x', boom)(), undefined);
        assert.strictEqual(lines.length, 1);
        assert.strictEqual(s.guard('y', (a, b) => a + b)(2, 3), 5);
        const o = { v: 7, f: s.guard('z', function () { return this.v; }) };
        assert.strictEqual(o.f(), 7);
    }],
    ['guard catches a rejected promise', () => {
        const { s, lines } = make();
        return s.guard('async', () => Promise.reject(new Error('later')))().then((v) => {
            assert.strictEqual(v, undefined);
            assert.ok(/error in async/.test(lines[0]));
        });
    }],
    ['4 errors in 10 s do not trip, 5 do; onTrip runs once; reset clears it', () => {
        const { s, at, lines } = make();
        let trips = 0;
        s.onTrip(() => { trips++; });
        s.onTrip(boom);                     // a throwing trip handler is contained
        const g = s.guard('x', boom);
        [0, 2000, 4000, 6000].forEach((t) => { at(t); g(); });
        assert.strictEqual(s.tripped(), false);
        at(9000); g();
        assert.strictEqual(s.tripped(), true);
        assert.strictEqual(trips, 1);
        at(9500); g(); g();
        assert.strictEqual(trips, 1);
        assert.strictEqual(lines.filter((l) => /^STOPPED/.test(l)).length, 1);
        s.reset();
        assert.strictEqual(s.tripped(), false);
    }],
    ['5 errors spread over 11 s do not trip', () => {
        const { s, at } = make();
        const g = s.guard('x', boom);
        [0, 2750, 5500, 8250, 11000].forEach((t) => { at(t); g(); });
        assert.strictEqual(s.tripped(), false);
    }],
    ['log: at most one line per name per 10 s', () => {
        const { s, at, lines } = make();
        const g = s.guard('x', boom);
        at(0); g(); at(5000); g(); at(10001); g();
        assert.strictEqual(lines.filter((l) => /error in x/.test(l)).length, 2);
    }],
    ['a log that throws is contained', () => {
        const s = createSafety({ cfg, log: { error: boom }, now: () => 0 });
        assert.strictEqual(s.guard('x', boom)(), undefined);
    }],
    ['onError: every recorded error calls it with the name, and lastErrorAt follows; a throwing handler is contained', () => {
        const { s, at } = make();
        const seen = [];
        s.onError((n) => seen.push(n));
        s.onError(boom);
        assert.strictEqual(s.lastErrorAt(), null);
        at(1234); s.guard('a', boom)();
        at(2000); s.guard('b', () => Promise.reject(new Error('x')))();
        return Promise.resolve().then(() => Promise.resolve()).then(() => {
            assert.deepStrictEqual(seen, ['a', 'b']);
            assert.strictEqual(s.lastErrorAt(), 2000);
            assert.strictEqual(s.guard('ok', () => 1)(), 1);
            assert.deepStrictEqual(seen, ['a', 'b'], 'no call without an error');
        });
    }],
    ['the trip says how to recover in plain words', () => {
        const { s, lines } = make();
        const g = s.guard('x', boom);
        for (let i = 0; i < cfg.safety.errorLimit; i++) g();
        assert.ok(lines.some((l) => /STOPPED .*Cover the cluster is turned off and on/.test(l)), lines.join('\n'));
    }],
    ['pollKill: true / false on a temp dir, true when the check itself fails', () => {
        const { s } = make();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-kill-'));
        const p = s.killFile(dir);
        assert.strictEqual(path.basename(p), 'DISABLE');
        assert.strictEqual(s.pollKill(fs, p), false);
        fs.writeFileSync(p, '');
        assert.strictEqual(s.pollKill(fs, p), true);
        fs.unlinkSync(p);
        fs.rmdirSync(dir);
        assert.strictEqual(s.pollKill({ existsSync: boom }, p), true);
    }],
];
