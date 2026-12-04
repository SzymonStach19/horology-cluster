'use strict';
/**
 * Horology Cluster - a mechanical-watch style cover over the instrument cluster (the cluster-render service's `panel`
 * target, 1920 x 720): a big centre dial (speed 0 to 260 km/h round the outside, revs 0 to 8 on the chapter ring, the
 * gear and the speed in figures below), oil and coolant, HV charge and fuel on the left, power and the e-motor on the
 * right, over a still watch movement. It covers the real speedometer, so it shows only while every guard holds
 * (logic.decide): the cover is on, the drive mode is allowed, a valid speed arrived within the speed timeout (1 s), no
 * BMW popup (when the car sends that signal, Safety > BMW popups), BMW does not hold the panel, no kill file, no recent
 * error, live data. Any of them failing drops the layer within one tick (100 ms), a build under way too. The cover is
 * one opaque layer (stages.js, shader.js dialsFs), built and confirmed by cluster-render's status (output.js) and shown
 * with u_alive 1, re-armed by a renderer animation (G's Dash's dead-man: a hung app's cover fades by itself when the
 * KOMBI plays it); a crashed or exited app's connection closes and the service drops its layer at once. Default off.
 * A hand with no data is not drawn (never parked at zero); no speed shows '---'.
 * Centre screen: the settings pages (ui.js), drawn only when something changes (a setting, the cover's reason, a
 * signal's status on the Safety page: present / missing / stale). Every callback goes through
 * safety.guard: nothing may throw out of the main loop (three app crashes in ~33 s wipe every app).
 * Tunables: config.js. Pure parts: logic.js, stages.js, units.js, hybrid.js.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const Car = require('./kit/car');
const L = require('./logic');
const U = require('./units');
const { createSafety } = require('./safety');
const { createOutput } = require('./output');
const { createLadder } = require('./ladder');
const ST = require('./stages');
const { createDiag } = require('./diaglog');
const RD = require('./renderer');
const { createPoll } = require('./poll');
const { ClusterRender } = require('./cluster_render_client');
const { Canvas } = require('./kit/canvas');
const { createUi } = require('./ui');
const P = require('./pages');
const H = require('./hybrid');

const CDS = 'de.bmw.infotainment.vehicle.CDS', V2 = 'de.bmw.infotainment.vehicle.Vehicle2';
const FES = 'de.bmw.infotainment.drivingexcitement.FES', KOMBI = 'de.bmw.infotainment.KombiIF';
const CCM = 'de.bmw.infotainment.checkcontrol.CheckControlMaster';
const KI2 = 'de.bmw.infotainment.KombiInterface_2', VI = 'de.bmw.infrastructure.VehicleInformation';
const EFF2 = 'de.bmw.infotainment.drivingexcitement.Efficiencytainment2';
const isNum = U.isNum;

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        try {
            const cfg = require('./config');
            const safety = createSafety({ cfg, log });
            const guard = safety.guard;
            const killPath = safety.killFile(ctx.dataDir);
            log.info('kill switch file: ' + killPath);
            // what was sent to cluster-render and what came back, every release check and test step (tools/car-logs.sh)
            const diag = createDiag(ctx.dataDir, cfg.diagLogKb);
            log.info('diagnostic log: ' + diag.file);
            diag('start: Horology Cluster ' + ((ctx.spec && ctx.spec.version) || '?') + ', node ' + process.version + ', kill file ' + killPath);
            const get = (k) => settings.get(k);
            const schema = settings.schema || (ctx.spec && ctx.spec.settings) || [];
            const moves = L.migrateSettings(get, schema);
            moves.forEach((w) => { try { settings.set(w[0], w[1]); } catch (e) { log.warn('settings migration ' + w[0] + ': ' + e); } });
            if (moves.length) log.info('settings migrated to v' + L.SETTINGS_V + ': ' + JSON.stringify(moves));
            const warned = Object.create(null);
            const read = () => {
                const r = L.readSettings(get, schema);
                r.bad.forEach((k) => { if (!warned[k]) { warned[k] = true; log.warn('settings: ' + k + ' was not valid, using ' + JSON.stringify(r.values[k])); } });
                return r.values;
            };
            let v = read();

            // the art: one deflated json in the app's art folder (art.pack on the car); without it the cover never arms
            let art = null;
            try { art = require('./kit/pack').open(path.join(__dirname, 'art')).json('art.json'); } catch (e) { art = null; }
            const artOk = !!(art && art.v === 1 && art.hands && art.glyphs && (art.items || []).length === ST.ART_ITEMS.length);
            if (!artOk) log.warn('art/art.json missing or not v1: the cover stays off');
            const styleOf = () => (v && v.background === 'black' ? 'black' : 'plate');
            const themeOf = () => (v && (v.theme === 'bmw' || v.theme === 'dark') ? v.theme : 'watch');
            const variantOf = () => styleOf() + ':' + themeOf();
            const viewStages = () => ST.horologyStages(art || {}, cfg, styleOf(), themeOf());
            const sc = (k, raw) => {
                const c = cfg.scaling[k];
                if (!c || !isNum(raw) || raw === c.invalid || (c.invalidFrom !== undefined && raw >= c.invalidFrom)) return null;
                return raw * c.factor + c.offset;
            };

            /* ---------- car state ---------- */
            let carMode = null, modeRaw, d = {}, speedAt = null, speedKmh = null, killed = safety.pollKill(fs, killPath);
            const cc = { active: new Set(), newAt: null };
            const vals = { fuelL: null, rangeKm: null,
                // PHEV (H.decode*): HV charge %, HV temperature C, eDRIVE / recuperation needle %, its time, the raw hybrid mode, e-range km
                socPct: null, hvTempC: null, driveNeedle: null, recupNeedle: null, needleAt: null, opMode: null, erangeKm: null };
            const opModesSeen = [];
            const seen = Object.create(null), watchRes = Object.create(null);
            // the dials are printed in km/h and C: the units are metric whatever the car uses
            const units = () => U.resolve('metric', {});
            const ifaceUp = (i) => !!(seen[i] || (watchRes[i] && watchRes[i].available));
            // monotonic on purpose: the startup wait for a signal must not stretch or shrink with a wall-clock jump
            const started = process.hrtime();
            const upMs = () => { const t = process.hrtime(started); return t[0] * 1e3 + t[1] / 1e6; };
            /**
             * A signal's interface: 'present' (the car answered or sent it), 'waiting' (its watch has not settled, in
             * the first signalWaitMs), 'unoffered' (no SOME/IP config for it on this unit, or the watch failed),
             * 'missing' (no answer). Missing and present-but-idle stay apart: an idle Check Control list is present.
             */
            const ifaceState = (i) => {
                if (ifaceUp(i)) return 'present';
                if (watchRes[i] && watchRes[i].error) return 'unoffered';
                return watchRes[i] || upMs() >= cfg.safety.signalWaitMs ? 'missing' : 'waiting';
            };
            // emulator hooks (emufeed.js, never on a car): the handlers each interface was watched with, a speed block
            const hooks = { handlers: Object.create(null), blockSpeed: false };

            const crSocket = process.env.HOROLOGY_CR_SOCKET || undefined;
            const output = createOutput({
                ClusterRender, socketPath: crSocket, log, cfg, guard, art: art || {}, diag, stages: viewStages,
                fault: (msg) => guard('cluster-render', () => { throw new Error(msg); })(),
            });
            // a closed connection's release, checked by a watcher that never makes a layer (renderer.verifyRelease)
            const verify = (why, done) => RD.verifyRelease({ ClusterRender, socketPath: crSocket, log, diag, guard, cfg }, why, done);
            let ladder = null, release = null;
            function checkRelease(why) { release = { pending: true, why }; verify(why, (v) => { release = v; changed(); }); }

            // speed: alive = a valid value (not 65535) within speedStaleMs, notified or polled with the getter
            const speedIn = (x) => {
                if (hooks.blockSpeed) return false;
                const k = sc('speedRaw', x && x.speedVehicleCentreOfGravity);
                if (k !== null) { speedAt = Date.now(); speedKmh = k; }
                return true;
            };
            // the getter is polled while the cover is armed, a test step runs or the Safety tab is open (parked() needs it)
            const speedPoll = createPoll({ field: 'statusCarSpeed2', name: 'speed', cfg: cfg.speedPoll, log,
                enabled: () => output.status().armed || !!(ladder && ladder.running()) || (pages.page() === P.IDS.indexOf('safety') && ui.isVisible('MAIN')) });
            const rpmPoll = createPoll({ field: 'statusEngineSpeed2', name: 'rpm', cfg: cfg.rpmPoll, log, enabled: () => output.status().shown && !d.demo });
            const watched = [];
            // 0.1.6: the car's raw gearbox values, the first 12 distinct ones (no G01 log of manual mode or the gears exists yet)
            const gearSeen = Object.create(null);
            let gearCount = 0;
            const gearboxLog = (x) => {
                let k = '';
                try { k = JSON.stringify(x); } catch (e) { k = String(x); }
                k = String(k).slice(0, 200);
                if (gearCount >= 12 || gearSeen[k]) return;
                gearSeen[k] = true; gearCount++;
                log.info('gearbox: ' + k); diag('gearbox: ' + k);
            };
            const signals = ctx.signals && Object.assign({}, ctx.signals, {
                watch(iface, inst, handlers, lg, opts) {
                    const h = {};
                    Object.keys(handlers || {}).forEach((f) => { const fn = handlers[f]; h[f] = (x) => { seen[iface] = true; return fn(x); }; });
                    let poll = null, own = null;
                    if (iface === V2 && h.statusCarSpeed2) { const f0 = h.statusCarSpeed2; own = (x) => { if (speedIn(x) !== false) f0(x); }; poll = speedPoll; h.statusCarSpeed2 = poll.wrap(own); }
                    if (iface === CDS && h.statusEngineSpeed2) { own = h.statusEngineSpeed2; poll = rpmPoll; h.statusEngineSpeed2 = poll.wrap(own); }
                    if (iface === VI && h.statusGearboxDrive) { const f0 = h.statusGearboxDrive; h.statusGearboxDrive = (x) => { gearboxLog(x); return f0(x); }; }
                    (hooks.handlers[iface] = hooks.handlers[iface] || []).push(h);
                    const p = Promise.resolve(ctx.signals.watch(iface, inst, h, lg, opts));
                    watched.push(p);
                    p.then(guard('watch ' + iface, (res) => { watchRes[iface] = res; if (poll) poll.attach(res, own); }), () => {});
                    return p;
                },
            });

            const walk = (o, fn) => {
                if (!o || typeof o !== 'object') return;
                if (Array.isArray(o)) { o.forEach((x) => walk(x, fn)); return; }
                fn(o);
                Object.keys(o).forEach((k) => { if (o[k] && typeof o[k] === 'object') walk(o[k], fn); });
            };
            const extra = {
                [FES]: {
                    statusFESVehicleDynamicSwitchHMI: guard('drive mode', (x) => {
                        const raw = x && x.actualValueModeDrivingExperience, m = L.driveModeOf(raw);
                        modeRaw = typeof raw === 'number' || typeof raw === 'string' ? String(raw).replace(/[^\x20-\x7e]/g, '?').slice(0, 20) : '?';
                        if (m === carMode) return;
                        carMode = m;
                        log.info('car drive mode ' + JSON.stringify(raw) + ' -> ' + (m || 'none'));
                        coverTick(); changed();
                    }),
                },
                [KOMBI]: {
                    statusRangeTankStatus: guard('tank', (x) => {
                        const f = x && x.fluidLevelFuelTank, r = x && x.range;
                        vals.fuelL = isNum(f) && f >= 0 && f < 255 ? f : null;
                        vals.rangeKm = isNum(r) && r >= 0 && r < 4095 ? r : null;
                    }),
                },
                [EFF2]: {
                    statusPowerRelativHybrid: guard('edrive needle', (x) => {
                        const n = H.decodeNeedle(x);
                        if (!n) return;
                        vals.driveNeedle = n.drive; vals.recupNeedle = n.recup; vals.needleAt = Date.now();
                    }),
                    statusChargeOfBatteryHybrid: guard('hv charge', (x) => { const s = H.decodeSoc(x); if (s !== null) vals.socPct = s; }),
                    statusBatteryTemperature: guard('hv temperature', (x) => { const t = H.decodeHvTemp(x, sc); if (t !== null) vals.hvTempC = t; }),
                    statusOperatingModeHybrid: guard('hybrid mode', (x) => {
                        const m = H.decodeOpMode(x);
                        if (m === null || m === vals.opMode) return;
                        vals.opMode = m;
                        // the mode's numbers are not mapped yet: the first ones are logged for the car-day check
                        if (opModesSeen.indexOf(m) < 0 && opModesSeen.length < 12) { opModesSeen.push(m); log.info('hybrid operating mode raw: ' + m); }
                    }),
                },
                [CCM]: {
                    basicList: guard('check control', (x) => {
                        walk(x, (o) => {
                            if (o.ccmId === undefined) return;
                            if (o.activeState === 'AKTIV' || o.activeState === 0) cc.active.add(o.ccmId); else cc.active.delete(o.ccmId);
                        });
                        coverTick();
                    }),
                },
                [KI2]: { newCCMessage: guard('new check control', () => { cc.newAt = Date.now(); coverTick(); }) },
            };
            const car = new Car(Object.assign({}, ctx, { signals }), ['rpm', 'temps', 'speed', 'gear', 'torque'], extra);

            /* ---------- the cover ---------- */
            /** Shown, or a build under way (its layers made or about to be): a failing guard drops it. */
            const active = (st) => st.shown || ['waiting', 'handover', 'confirming', 'writing'].indexOf(st.build.state) >= 0;
            let since = null, dec = { want: false, reason: 'off' }, lastStats = Date.now();
            let sigKey = '', ccWas = '', heldUntil = null, busyWas = '';
            // the rpm path's timing for the log
            const perf = { sendMs: 0 };
            const msSince = (t0) => { const t = process.hrtime(t0); return t[0] * 1e3 + t[1] / 1e6; };
            const recentError = (now) => { const e = safety.lastErrorAt(); return isNum(e) && now - e >= 0 && now - e < cfg.safety.showHoldMs; };
            /** Parked enough for a test step: in P, or the last valid speed under cfg.test.parkedKmh. */
            const parked = () => d.stage === 'P' || (isNum(speedKmh) && speedKmh < cfg.test.parkedKmh);
            /** The newest release check: the watcher's after a close, or the cover connection's own after a drop. */
            const latestRelease = (st) => (release && (release.pending || !st.release || release.at >= st.release.at) ? release : st.release) || null;
            /** Every signal and guard state the Safety page shows (coarse: no counters, so it redraws only on a change). */
            function sigNow(now) {
                const st = output.status();
                return {
                    speed: L.speedStatus(speedAt, now, v.speedStaleMs, cfg), mode: carMode, modeRaw, fes: ifaceState(FES),
                    cc: ifaceState(CCM), ccUp: cc.active.size, ki2: ifaceState(KI2), rpm: ifaceState(CDS),
                    link: st.link, target: st.target, holder: st.holder, reason: st.reason, shown: st.shown, art: artOk,
                    killed, tripped: safety.tripped(), errorRecent: recentError(now), demo: !!d.demo,
                    hud: st.targets.hud ? st.targets.hud.state : null, rendering: st.rendering, cap: st.cap, lastError: st.lastError,
                    busy: st.busy, others: st.others, warm: st.warm, release: latestRelease(st), test: ladder ? ladder.status() : null, build: st.build,
                };
            }
            const model = () => ({ get, schema, cfg, carMode, reason: dec.reason, version: (ctx.spec && ctx.spec.version) || '', sig: sigNow(Date.now()) });
            // why the cover is off, in the log: once a reason per 10 s (a backward clock jump logs again, KB-ANY-204)
            const whyAt = Object.create(null);
            function whyLog(reason, now) {
                if (reason === 'showing' || reason === 'hold') return;
                if (now >= whyAt[reason] && now - whyAt[reason] < 10000) return;
                whyAt[reason] = now;
                log.info('why off: ' + P.whyOf(model()).short);
            }
            function rearm() {
                const want = v.coverOn === true && !killed && !safety.tripped() && artOk;
                if (want) {
                    if (ladder && ladder.running()) ladder.stop('Cover the cluster turned on');
                    output.arm(variantOf());
                } else if (output.status().armed) {
                    const why = v.coverOn !== true ? 'cover off' : killed ? 'kill file' : safety.tripped() ? 'stopped after errors' : 'no art';
                    output.disarm(why);
                    since = null;
                    checkRelease(why);
                }
            }
            /** The layer's values: each null when its signal is missing or stale (that hand is not drawn). */
            function frame() {
                const now = Date.now(), kmh = isNum(speedKmh) ? speedKmh * cfg.speedFactor : null, rpm = isNum(d.rpm) ? d.rpm : null;
                const needleFresh = isNum(vals.needleAt) && now - vals.needleAt >= 0 && now - vals.needleAt <= cfg.hybrid.needleStaleMs;
                return {
                    mph: kmh === null ? null : kmh / U.KM_PER_MI, rpm,      // rpm: also the KNOWN step's needle
                    speed: kmh, gear: L.gearLabel(d.stage, d.gear), mode: carMode,     // mode: the word on the revs dial
                    oil: isNum(d.oil) ? d.oil : null, coolant: isNum(d.coolant) ? d.coolant : null,
                    charge: isNum(vals.socPct) ? vals.socPct : null,
                    fuel: isNum(vals.fuelL) && cfg.tankLitres > 0 ? Math.min(100, vals.fuelL / cfg.tankLitres * 100) : null,
                    power: H.enginePower(d.torque, rpm),
                    emotor: needleFresh ? H.emotorScale(vals.driveNeedle, vals.recupNeedle) : null,
                    level: L.levelOf(cfg, v),
                };
            }
            function coverTick() {
                const now = Date.now(), st = output.status(), ccs = ifaceState(CCM);
                const s = {
                    coverOn: v.coverOn, killed, tripped: safety.tripped(), demo: !!d.demo, art: artOk, link: st.link,
                    cc: ccs === 'present' || ccs === 'waiting' ? ccs : 'missing',
                    ccActive: cc.active.size > 0, ccNewAt: cc.newAt, target: st.target, holder: st.holder, speedAt,
                    lastErrorAt: safety.lastErrorAt(), mode: carMode, when: v.whenToShow,
                    popupGuard: v.popupGuard, modeMissingDrop: v.modeMissingDrop, staleMs: v.speedStaleMs,
                    busy: st.busy, heldUntil,
                };
                const r = L.decide(s, now, since, cfg);
                since = r.since;
                const before = dec.reason;
                dec = r;
                if (!r.want && active(st)) {
                    output.drop(r.reason);
                    if (r.reason === 'held') { heldUntil = now + cfg.renderer.heldBackoffMs; log.info('cover: BMW took the panel (' + (st.reason || st.holder || st.target) + '): asking again in ' + cfg.renderer.heldBackoffMs / 1000 + ' s'); }
                } else if (r.want && !st.shown) output.show(frame());      // builds stage by stage; logs "cover: shown" when done
                else if (r.want) output.update(frame());
                output.tick(Date.now());   // after show() stamped its start: an older `now` would read as a clock jump
                if (st.busy !== busyWas) {
                    busyWas = st.busy;
                    if (st.busy) { log.warn('cover: another app is using the cluster (' + st.busy + '): the cover waits'); output.requestStatus('another app: ' + st.busy); }
                }
                const key = JSON.stringify(sigNow(now));
                if (r.reason !== before || key !== sigKey) { sigKey = key; changed(); }
                if (r.reason !== before) whyLog(r.reason, now);
                if (ccs !== ccWas) { ccWas = ccs; log.info('BMW popup signal (CheckControlMaster): ' + ccs); }
            }
            const tick = guard('cover', () => {
                const k = safety.pollKill(fs, killPath);
                if (k !== killed) {
                    killed = k;
                    log.warn(k ? 'kill file found: cover off' : 'kill file gone: cover allowed');
                    if (k && ladder) ladder.stop('kill file');
                    rearm(); changed();
                }
                coverTick();
                const now = Date.now();
                if (ladder) ladder.tick(now, { parked: parked() });
                if (now < lastStats || now - lastStats >= cfg.statsLogMs) {
                    const sp = speedPoll.stats();
                    log.info('speed alive ' + (isNum(speedAt) ? (now - speedAt) + ' ms ago' : 'never') + ', notified/s ' + sp.notified.toFixed(1) + ', speed poll ' + sp.polled.toFixed(1) + '/s, poll failures ' + sp.fails + ', cover ' + dec.reason + ', popups ' + ifaceState(CCM) + ', drive mode ' + (carMode || 'missing'));
                    const rp = rpmPoll.stats(), w = output.wireStats(), f1 = (x) => (x === null ? '-' : x.toFixed(x < 10 ? 1 : 0));
                    log.info('rpm notified/s ' + rp.notified.toFixed(1) + ' (gap p50/p90 ' + f1(rp.gapP50) + '/' + f1(rp.gapP90) + ' ms), rpm poll ' + rp.polled.toFixed(1) +
                        '/s (rtt p50 ' + f1(rp.rttP50) + ' ms, fails ' + rp.fails + '), sample->send max ' + f1(perf.sendMs) +
                        ' ms, socket blocked ' + w.blocked + ' of ' + w.ticks + ' pump ticks');
                    perf.sendMs = 0;
                    lastStats = now;
                }
            });
            safety.onError(() => { if (active(output.status())) output.drop('error'); since = null; });
            safety.onTrip(() => {
                if (ladder) ladder.stop('stopped after errors');
                if (output.disarm('stopped after errors')) checkRelease('stopped after errors');
                since = null; changed();
            });

            /* ---------- samples ---------- */
            car.onSample(guard('sample', (data) => {
                const t0 = process.hrtime();
                d = data;
                // the hands follow each sample at once (Shift Lights' latency lesson), the rest the tick
                if (dec.want && output.status().shown) output.update(frame());
                perf.sendMs = Math.max(perf.sendMs, msSince(t0));
            }), guard('source', () => { coverTick(); changed(); }));

            /* ---------- settings pages ---------- */
            const pages = createUi();
            let drawQueued = false;
            const draw = guard('draw', () => {
                drawQueued = false;
                if (!ui.isVisible('MAIN')) return undefined;
                const t = ctx.theme(), cv = ctx.canvas(1600, 520).clear(t.bg);
                pages.draw(cv, t, model(), act);
                return ui.image('MAIN_GFX', cv);
            });
            function changed() { if (!drawQueued) { drawQueued = true; setTimeout(draw, 0); } }
            /** A page control: its settings writes, or an action (the test pattern's steps and STOP). */
            const act = (writes, action) => guard('ui ' + (action || writes.map((w) => w[0]).join(' ')), () => {
                if (action) doAction(action);
                writes.forEach((w) => settings.set(w[0], w[1]));
            });
            let card = null;
            const knownCard = () => card || (card = ST.knownCard(Canvas, (ctx.spec && ctx.spec.version) || ''));
            ladder = createLadder({
                cfg, log, diag, verify, changed, frame: () => frame(), art: art || {}, knownCard, stages: viewStages,
                units: variantOf,
                makeOutput: (opts) => createOutput(Object.assign({ ClusterRender, socketPath: crSocket, log, cfg, guard, art: art || {}, diag, fault: (msg) => log.warn('test: ' + msg) }, opts)),
            });
            function doAction(a) {
                const m = /^test:([1-6]|stop)$/.exec(a);
                if (!m) return;
                if (m[1] === 'stop') ladder.stop('stop button');
                else if (!artOk && Number(m[1]) >= 5) log.warn('test: step ' + m[1] + ' needs the art file');
                else ladder.start(Number(m[1]), { armed: output.status().armed, parked: parked() });
                changed();
            }
            hooks.action = doAction;           // emulator only (emufeed.js)

            let wasOn = v.coverOn === true;
            settings.onChange(guard('settings', (key, value) => {
                v = read();
                if (key === 'coverOn') {
                    if (value === true && !wasOn && safety.tripped()) { safety.reset(); log.info('safety reset by Cover the cluster'); }
                    wasOn = value === true;
                }
                rearm();                                   // cover off: disarmed here, not on the next tick
                coverTick();
                changed();
            }));
            ui.onClick('BTN_COVER', guard('cover on/off', () => settings.cycle('coverOn')));
            if (ctx.hideButton) ['BTN_COVER', 'BTN_ALL'].forEach((b) => ctx.hideButton(b));
            ui.onClick('BTN_ALL', guard('settings button', () => ui.open && ui.open('SETTINGS')));
            ui.onVisible(guard('visible', (name, on) => { if (name === 'MAIN' && on) changed(); }));
            if (ctx.onTab) ctx.onTab(guard('tab', (i) => { pages.tab(i); changed(); }));
            if (ctx.onLayout) ctx.onLayout(guard('layout', changed));
            if (ui.onFocus) ui.onFocus(guard('focus', (name, on) => { if (name === 'MAIN' && on) changed(); }));

            // exit: drop and close at once (best effort; a crash closes the socket and the service drops the layers)
            process.on('exit', () => {
                try { if (ladder) ladder.stop('exit', true); } catch (e) { /* exiting */ }
                try { output.disarm('exit'); } catch (e) { /* exiting */ }
            });
            if (process.env.HOROLOGY_EMU_FEED) require('./emufeed').start(process.env.HOROLOGY_EMU_FEED, hooks, log, guard);

            Promise.all(watched).then(guard('polls start', () => {
                speedPoll.start(); rpmPoll.start();
                log.info('signals after the watches: ' + P.sigSummary(model()));
            }), (e) => log.warn('polls not started: ' + e));
            setInterval(tick, cfg.safety.tickMs);
            // the dead-man re-arm (output.pump: a new animation every aliveRearmMs while something of ours is shown)
            setInterval(guard('alive', () => { const now = Date.now(); output.pump(now); if (ladder) ladder.pump(now); }), cfg.safety.alivePumpMs);
            rearm();
            changed();
            log.info('started: cover ' + (v.coverOn ? 'on' : 'off') + ', when ' + v.whenToShow + ', BMW popups ' + v.popupGuard + ', drop if no drive mode ' + v.modeMissingDrop +
                ', speed timeout ' + v.speedStaleMs + ' ms, brightness ' + v.bright + ' %');
        } catch (e) {
            log.error('start: ' + (e && e.stack || e));
        }
    },
});
