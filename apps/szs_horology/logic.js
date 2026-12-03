'use strict';
/**
 * logic.js - Horology Cluster's decisions, pure: no I/O, no clock of its own (every time is passed in), Node 8.
 *
 *   driveModeOf(raw)              FES statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience ->
 *                                 'sportplus' | 'sport' | 'comfort' | null (Shift Lights' decoding)
 *   allowed(mode, when)           the "When to show" setting against the car's drive mode
 *   decide(s, now, since)         -> { want, reason, since }: whether the cover may show now. Every condition
 *                                 must hold for showHoldMs on the passed wall clock first; any failing one
 *                                 gives want false at once, with its reason. The Safety settings (BMW popups,
 *                                 drop if no drive mode, speed timeout) come in s; anything unknown is the strict side.
 *   speedStatus(at, now, ms, cfg) 'present' | 'stale' | 'missing': the speed signal as the speed guard sees it
 *   gearGlyph(stage, gear)        the gear: P R N, the engaged gear's digit, D, or '-'; gearLabel: 'D3' for a gear in D
 *   readSettings(get, schema)     the saved settings checked against app.json (bad -> default, or the strict side
 *                                 for a Safety setting)
 *   migrateSettings(get, schema)  the writes that bring an older settings.json to this shape
 *   levelOf(cfg, v)               the brightness: the setting times night dim
 */
const { clean } = require('./settings_check');

const SETTINGS_V = 2;       // settings.json shape: 2 = the Safety settings (0.1.1), 1 = 0.1.0
const RANK = { sportplus: 3, sportind: 2, sport: 2, comfort: 0 };
const NEED = { sportplus: 3, sport: 2 };
const POPUP_GUARDS = ['auto', 'require', 'ignore'];
/** A Safety setting saved with a value that is not valid takes its strict side, never a weaker default. */
const STRICT = { popupGuard: 'require', modeMissingDrop: true };
const NEW_IN_V2 = ['popupGuard', 'modeMissingDrop', 'speedStaleMs'];
const REASONS = {
    showing: 'Showing',
    hold: 'Showing in a moment',
    off: 'Off',
    kill: 'Off: kill file',
    tripped: 'Stopped after errors: turn the cover off and on',
    demo: 'Demo data: the cover never shows on demo data',
    noart: 'The art file is missing or damaged: reinstall the app',
    renderer: 'Cluster renderer not connected',
    nocc: 'No BMW popup signal, and BMW popups is set to Require',
    ccwait: 'Checking for the BMW popup signal',
    cc: 'BMW popup: the cover gives way',
    busy: 'Another app is using the cluster: turn off Shift Lights cluster/HUD',
    held: 'BMW holds the cluster panel (a popup or the speech dialog)',
    nospeed: 'No fresh speed signal: the cover stays off',
    error: 'Error: the cover gives way for a moment',
    nomode: 'No drive-mode signal, and Drop if missing is on',
    mode: 'Waiting for the drive mode',
};

const num = (v) => typeof v === 'number' && isFinite(v);

function driveModeOf(raw) {
    let v = raw;
    if (typeof v === 'string' && /^\d+$/.test(v.trim())) v = Number(v.trim());
    // Sport Individual is its own mode (3; on a plug-in hybrid 16), and the plug-in hybrids' numbers
    // (PHEV_SPORT_STANDARD 15 ... BOOST 28, as upstream idrive7-apps ambient_config / live_adjustments decode them)
    if (typeof v === 'number') {
        if (v === 2 || v === 23 || v === 28) return 'sportplus';       // Sport+, PHEV Sport+, Sport Boost
        if (v === 3 || v === 16) return 'sportind';                    // Sport Individual, PHEV Sport Individual
        if (v === 1 || v === 15) return 'sport';                       // Sport, PHEV Sport
        if (((v >= 4 && v <= 10) || (v >= 17 && v <= 21)) && Math.floor(v) === v) return 'comfort';   // Comfort, Eco, Adaptive; Hybrid, Electric
        return null;
    }
    if (typeof v !== 'string') return null;
    const s = v.trim().toUpperCase();
    if (s.indexOf('SPORT_EXPERT') === 0 || s === 'PHEV_SPORT_PLUS' || s === 'BOOST') return 'sportplus';
    if (s.indexOf('SPORT_INDIVIDUAL') === 0 || s === 'PHEV_SPORT_INDIVIDUAL') return 'sportind';
    if (s.indexOf('SPORT') === 0 || s === 'PHEV_SPORT_STANDARD') return 'sport';
    if (s.indexOf('COMFORT') === 0 || s.indexOf('ECO') === 0 || s.indexOf('ADAPTIVE') === 0 || s.indexOf('PHEV_HYBRID') === 0 || s.indexOf('PHEV_ELECTRIC') === 0) return 'comfort';
    return null;
}

/** "Sport+ only" needs Sport+, "Sport and above" Sport or Sport+ (Sport individual decodes as Sport), "Always" any. */
function allowed(mode, when) {
    if (when === 'always') return true;
    if (when === 'sportind') return mode === 'sportind';    // only in Sport Individual
    const need = NEED[when] || NEED.sportplus;            // a garbage value is the strictest
    return Object.prototype.hasOwnProperty.call(RANK, mode) && RANK[mode] >= need;
}

/** BMW popups as the guard reads it: 'auto' | 'require' | 'ignore'; anything else is the strict 'require'. */
const popupGuardOf = (x) => (POPUP_GUARDS.indexOf(x) >= 0 ? x : STRICT.popupGuard);
/** The speed timeout in use (ms): a value within the safety bounds, else the tested default. Never off. */
function staleMsOf(x, cfg) {
    const S = cfg.safety;
    return num(x) && x >= S.speedStaleMinMs && x <= S.speedStaleMaxMs ? x : S.speedStaleMs;
}
/** The speed signal: 'missing' (never a valid one), 'stale' (older than the timeout, or from the future: a clock jump), 'present'. */
function speedStatus(at, now, ms, cfg) {
    if (!num(at)) return 'missing';
    return now - at > staleMsOf(ms, cfg) || now < at ? 'stale' : 'present';
}

/** The first condition that keeps the cover off, or ''. s: see decide. */
function blocker(s, now, cfg) {
    const S = cfg.safety, pg = popupGuardOf(s.popupGuard);
    const cc = s.cc === 'present' || s.cc === 'missing' ? s.cc : 'waiting';    // an unknown state counts as not answered yet
    if (s.coverOn !== true) return 'off';
    if (s.killed) return 'kill';
    if (s.tripped) return 'tripped';
    if (s.demo) return 'demo';
    if (s.art !== true) return 'noart';
    if (s.link !== 'ready') return 'renderer';
    if (s.busy) return 'busy';                                                  // the shared scene is another app's
    if (pg === 'require' && cc !== 'present') return 'nocc';
    if (pg === 'auto' && cc === 'waiting') return 'ccwait';
    if (pg !== 'ignore' && s.ccActive) return 'cc';
    if (pg !== 'ignore' && num(s.ccNewAt) && now - s.ccNewAt >= 0 && now - s.ccNewAt < S.showHoldMs) return 'cc';
    if (s.target === 'waiting' || s.target === 'parked') return s.holder === 'foreign' ? 'busy' : 'held';
    const back = cfg.renderer.heldBackoffMs;                                    // after BMW took it: wait before asking again
    if (num(s.heldUntil) && now < s.heldUntil && s.heldUntil - now <= back) return 'held';
    if (speedStatus(s.speedAt, now, s.staleMs, cfg) !== 'present') return 'nospeed';
    if (num(s.lastErrorAt) && now - s.lastErrorAt >= 0 && now - s.lastErrorAt < S.showHoldMs) return 'error';
    const known = Object.prototype.hasOwnProperty.call(RANK, s.mode);
    if (!known && s.modeMissingDrop !== false) return 'nomode';                 // only an explicit false lets it through
    if (!allowed(s.mode, s.when)) return 'mode';
    return '';
}

/**
 * s = { coverOn, killed, tripped, demo, art (the art loaded), link ('ready' once cluster-render answered),
 * cc ('present' | 'waiting' | 'missing': the Check Control list), ccActive, ccNewAt, target, holder (the panel
 * target's last event), busy (renderer.busyOf: why the shared scene is another app's, or ''), heldUntil (wall ms: BMW
 * took the panel, ask again after it), speedAt (wall ms of the last valid speed), lastErrorAt, mode (null: no drive mode), when,
 * popupGuard, modeMissingDrop, staleMs (the Safety settings) }. since: when every condition last started holding
 * (null: not holding). A clock that jumps backwards restarts the hold (KB-ANY-203).
 */
function decide(s, now, since, cfg) {
    const S = cfg.safety, b = blocker(s || {}, now, cfg);
    if (b) return { want: false, reason: b, since: null };
    const t0 = num(since) && since <= now ? since : now;
    const want = now - t0 >= S.showHoldMs;
    return { want, reason: want ? 'showing' : 'hold', since: t0 };
}

/**
 * What the gear spot shows (Shift Lights' gearGlyph, never empty while driving). stage:
 * the selector 'P' / 'R' / 'N' / 'D' (kit/car.js; manual mode stays D, the car's enums have no M or S), gear: the engaged
 * gear (1 up, 0 = N or P not told apart, -1 = R). P R N -> that letter; D (or no stage) with a whole gear 1 to 8 -> its
 * digit; D with no usable gear -> 'D'; no stage and gear -1 -> 'R'; anything else -> '-'. No M prefix, no guess.
 */
function gearGlyph(stage, gear) {
    if (stage === 'P' || stage === 'R' || stage === 'N') return stage;
    const none = stage === undefined || stage === null;
    if (stage !== 'D' && !none) return '-';
    const whole = typeof gear === 'number' && Math.floor(gear) === gear;
    if (whole && gear >= 1 && gear <= 8) return String(gear);
    if (stage === 'D') return 'D';
    return whole && gear === -1 ? 'R' : '-';
}

/** The gear label under the centre dial: gearGlyph, with an engaged gear in D as 'D' and its digit ('D3'). */
function gearLabel(stage, gear) {
    const g = gearGlyph(stage, gear);
    return /^[1-8]$/.test(g) ? 'D' + g : g;
}

/* ---------- settings ---------- */

/**
 * The saved settings checked against app.json (a bad value -> its default, its key in bad; a Safety setting's bad
 * value -> its strict side, STRICT).
 */
function readSettings(get, schema) {
    const raw = {};
    (schema || []).forEach((s) => { let v; try { v = get(s.key); } catch (e) { v = undefined; } if (v !== undefined) raw[s.key] = v; });
    const r = clean(schema, raw), v = r.values, bad = r.bad.slice();
    Object.keys(STRICT).forEach((k) => { if (bad.indexOf(k) >= 0) v[k] = STRICT[k]; });
    return { values: v, bad };
}

/**
 * The writes that bring an older settings.json to this shape. 0.1.0 (v1) had no Safety settings: each one not saved
 * gets its app.json default written (BMW popups = Use when the car sends it), then _settingsV. A saved value is
 * never overwritten here: a bad one is read as its strict side (readSettings). Never throws.
 */
function migrateSettings(get, schema) {
    const g = (k) => { try { return get(k); } catch (e) { return undefined; } };
    if (g('_settingsV') === SETTINGS_V) return [];
    const writes = [];
    NEW_IN_V2.forEach((k) => {
        const s = (schema || []).filter((x) => x && x.key === k)[0];
        if (s && g(k) === undefined) writes.push([k, s.default]);
    });
    writes.push(['_settingsV', SETTINGS_V]);
    return writes;
}

/** Brightness 0..1: the setting (%) times night dim. */
const levelOf = (cfg, v) => Math.round((num(v.bright) ? v.bright : 100) / 100 * (v.nightDim === true ? cfg.nightDim : 1) * 1000) / 1000;

module.exports = {
    SETTINGS_V, RANK, REASONS, POPUP_GUARDS, STRICT, driveModeOf, allowed, decide, blocker, popupGuardOf,
    staleMsOf, speedStatus, gearGlyph, gearLabel, readSettings, migrateSettings, levelOf,
};
