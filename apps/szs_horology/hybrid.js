'use strict';
/**
 * hybrid.js - the PHEV and power values of Horology Cluster, decoded. Pure, Node 8, never throws (a bad value is null).
 * Field names and ranges follow Cluster+ (chyiz/idrive7-cluster-plus apps/cluster_metrics/signals.js, GPL-3.0; only the
 * names and limits are taken, the code here is our own), which reads them on a G30 530e. [U] on other PHEVs (X5 45e).
 *
 *   decodeNeedle(x)      Efficiencytainment2.statusPowerRelativHybrid -> { drive, recup } (% of the eDRIVE / CHARGE needle)
 *   decodeSoc(x)         Efficiencytainment2.statusChargeOfBatteryHybrid -> HV charge 0..100 % (the raw value in half
 *                        percent, 0..200, as Eco Quest reads it [U])
 *   decodeHvTemp(x, sc)  Efficiencytainment2.statusBatteryTemperature -> C (sc: main.js's scaling, key batteryTemp)
 *   decodeOpMode(x)      Efficiencytainment2.statusOperatingModeHybrid -> the raw mode number (not mapped yet)
 *   decodeErange(x, mi)  KombiIF.displayRangeElectricVehicle -> km (mi: the value comes in miles)
 *   enginePower(nm, rpm) the engine's power in kW from its torque (Nm) and revs: nm x rpm / 9549, never under 0;
 *                        null without both
 *   emotorScale(drive, recup)  the e-motor ring's value from the eDRIVE needle: drive 0..100 % -> 0..80, recuperation
 *                        0..100 % -> 0..-30 (the CHARGE zone); the ring's numbers are the needle's share, not kW [U]
 */
const KM_PER_MI = 1.609344;
const isNum = (x) => typeof x === 'number' && isFinite(x);

/** The record that holds a field: the value itself, or the first element of a list under any key. */
function recordWith(x, field) {
    if (!x || typeof x !== 'object') return null;
    if (x[field] !== undefined) return x;
    const keys = Object.keys(x);
    for (let i = 0; i < keys.length; i++) {
        const sub = x[keys[i]];
        if (Array.isArray(sub) && sub[0] && typeof sub[0] === 'object' && sub[0][field] !== undefined) return sub[0];
    }
    return null;
}
/** A plain number, or that field of the record. */
function fieldOf(x, field) {
    if (isNum(x)) return x;
    const r = recordWith(x, field);
    return r ? r[field] : undefined;
}

function decodeNeedle(x) {
    const r = recordWith(x, 'displayActualValuePowerRelativeDrivingElectric');
    if (!r) return null;
    const d = r.displayActualValuePowerRelativeDrivingElectric, c = r.displayActualValuePowerRelativeRecuperation;
    if (!isNum(d) || !isNum(c) || d < 0 || c < 0 || d > 254 || c > 254) return null;    // 255: no value
    return { drive: Math.min(d, 100), recup: Math.min(c, 100) };
}

function decodeSoc(x) {
    const s = fieldOf(x, 'displayChargingConditionHighVoltageStorage');
    return isNum(s) && s >= 0 && s <= 200 ? s / 2 : null;
}

function decodeHvTemp(x, sc) {
    const raw = fieldOf(x, 'actualValueTemperatureHighVoltageStorage');
    const t = typeof sc === 'function' ? sc('batteryTemp', raw) : null;
    return isNum(t) && t > -40 && t < 85 ? t : null;
}

function decodeOpMode(x) {
    const m = fieldOf(x, 'displayOperatingModeDriveHybrid');
    return isNum(m) && m >= 0 && m < 4095 && Math.floor(m) === m ? m : null;
}

function decodeErange(x, inMiles) {
    const r = fieldOf(x, 'displayRangeElectricVehicle');
    if (!isNum(r) || r < 0 || r >= 4095) return null;
    return inMiles ? r * KM_PER_MI : r;
}

function enginePower(nm, rpm) {
    if (!isNum(nm) || !isNum(rpm)) return null;
    return Math.max(0, nm * rpm / 9549);
}

function emotorScale(drive, recup) {
    const d = isNum(drive) ? Math.max(0, Math.min(100, drive)) : 0, r = isNum(recup) ? Math.max(0, Math.min(100, recup)) : 0;
    if (!isNum(drive) && !isNum(recup)) return null;
    return r > d ? -r * 0.3 : d * 0.8;
}

module.exports = { decodeNeedle, decodeSoc, decodeHvTemp, decodeOpMode, decodeErange, enginePower, emotorScale, recordWith };
