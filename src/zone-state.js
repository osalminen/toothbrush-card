// The zone guide: which brushing zone is live and how much of each is done.
//
// The integration's brushing_zone sensor reports one zone key as its state and
// carries the per-zone numbers as attributes. Everything here is pure: it turns
// those attributes into plain maps and answers questions about them, so the
// card only has to draw.
//
// Two layouts exist. The 6-zone layout is four quadrants and two fronts. The
// 16-zone layout splits each of those into surfaces (outer, chewing, inner;
// fronts have no chewing surface).

/** The only attribute schema this module understands. */
export const ZONE_SCHEMA = 1;

/** The 6-zone layout, in the order the integration lists it. */
export const ZONES_6 = [
    'upper_right', 'upper_left', 'lower_right', 'lower_left',
    'upper_front', 'lower_front',
];

const SURFACES = ['outer', 'chewing', 'inner'];
const FRONT_SURFACES = ['outer', 'inner'];
const isFront = (base) => base.endsWith('_front');

/** The 16-zone layout: each 6-zone key followed by its surfaces. */
export const ZONES_16 = ZONES_6.flatMap((base) =>
    (isFront(base) ? FRONT_SURFACES : SURFACES).map((s) => `${base}_${s}`));

/** 6-zone key -> id suffix of the SVG group (`zone-ur` and so on). */
export const ZONE_GROUPS = {
    upper_right: 'ur', upper_left: 'ul', lower_right: 'lr', lower_left: 'll',
    upper_front: 'uf', lower_front: 'lf',
};

/** Both-jaw states: key -> { side, surface }, per layout (surface null in 6). */
const BOTH_16 = {
    right_outer_both: { side: 'right', surface: 'outer' },
    left_outer_both: { side: 'left', surface: 'outer' },
    front_outer_both: { side: 'front', surface: 'outer' },
};
const BOTH_6 = {
    right_both: { side: 'right', surface: null },
    left_both: { side: 'left', surface: null },
    front_both: { side: 'front', surface: null },
};
const bothInfo = (state) => {
    if (typeof state !== 'string') return null;
    if (Object.hasOwn(BOTH_16, state)) return BOTH_16[state];
    if (Object.hasOwn(BOTH_6, state)) return BOTH_6[state];
    return null;
};

const SET_6 = new Set(ZONES_6);
const SET_16 = new Set(ZONES_16);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sum = (list) => list.reduce((a, b) => a + b, 0);
const clampPct = (n) => Math.min(100, Math.max(0, n));

/** The 6-zone key for a 6- or 16-zone key, else null. */
export function zoneBase(key) {
    if (typeof key !== 'string') return null;
    if (SET_6.has(key)) return key;
    if (!SET_16.has(key)) return null;
    return key.slice(0, key.lastIndexOf('_'));
}

/** 'outer' | 'chewing' | 'inner' for a 16-zone key, else null. */
export function zoneSurface(key) {
    if (typeof key !== 'string' || !SET_16.has(key)) return null;
    return key.slice(key.lastIndexOf('_') + 1);
}

/** Keep only valid keys of the layout whose values are finite and >= 0. */
function cleanMap(raw, keys) {
    const out = {};
    if (!isObject(raw)) return out;
    for (const key of keys) {
        const v = raw[key];
        if (typeof v === 'string' && v.trim() === '') continue;
        if (typeof v !== 'number' && typeof v !== 'string') continue;
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) out[key] = n;
    }
    return out;
}

/**
 * Read the zone attributes of the sensor, or of last_session, which has no
 * schema (pass { requireSchema: false }). Null when they are not usable.
 */
export function parseZoneData(attrs, { requireSchema = true } = {}) {
    if (!isObject(attrs)) return null;
    if (requireSchema && attrs.zone_schema !== ZONE_SCHEMA) return null;
    const layout = Number(attrs.zone_layout);
    if (layout !== 6 && layout !== 16) return null;
    const keys = layout === 6 ? ZONES_6 : ZONES_16;
    const raw = attrs.coverage_pct;
    const pct = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '')
        ? Number(raw) : NaN;
    return {
        layout,
        coveragePct: Number.isFinite(pct) ? clampPct(Math.floor(pct)) : null,
        allCovered: typeof attrs.zone_all_covered === 'boolean' ? attrs.zone_all_covered : null,
        seconds: cleanMap(attrs.zone_seconds, keys),
        coverage: cleanMap(attrs.zone_coverage_pct, keys),
        targets: cleanMap(attrs.zone_target_seconds, keys),
        highPressure: cleanMap(attrs.zone_high_pressure_seconds, keys),
    };
}

/**
 * Show the data in the wanted layout: 'auto' | 6 | 16 (numbers or strings).
 * Only 16 -> 6 changes anything; a new object comes back either way.
 */
export function toLayout(data, wanted) {
    if (!data) return data;
    if (Number(wanted) !== 6 || data.layout !== 16) {
        return {
            layout: data.layout,
            coveragePct: data.coveragePct ?? null,
            allCovered: data.allCovered ?? null,
            seconds: { ...data.seconds },
            coverage: { ...data.coverage },
            targets: { ...data.targets },
            highPressure: { ...data.highPressure },
        };
    }

    // The integration's total and all-covered flag describe the 16 zones, so
    // they are dropped when the card shows 6.
    const out = { layout: 6, coveragePct: null, allCovered: null, seconds: {}, coverage: {}, targets: {}, highPressure: {} };
    for (const base of ZONES_6) {
        const surfaces = ZONES_16.filter((k) => zoneBase(k) === base);
        const pick = (map) => surfaces.filter((k) => k in map);
        const sec = pick(data.seconds);
        if (sec.length) out.seconds[base] = sum(sec.map((k) => data.seconds[k]));
        const hp = pick(data.highPressure);
        if (hp.length) out.highPressure[base] = sum(hp.map((k) => data.highPressure[k]));
        const tg = pick(data.targets);
        if (tg.length) out.targets[base] = sum(tg.map((k) => data.targets[k]));
        if (out.targets[base] > 0) {
            const done = sum(tg.map((k) => Math.min(data.seconds[k] || 0, data.targets[k])));
            out.coverage[base] = Math.round((100 * done) / out.targets[base]);
        } else {
            const cov = pick(data.coverage);
            if (cov.length) {
                out.coverage[base] = Math.round(sum(cov.map((k) => data.coverage[k])) / cov.length);
            }
        }
    }
    return out;
}

/** { zoneKey: 0..1 } for every key of the layout. */
export function zoneLevels(data) {
    const keys = data && data.layout === 16 ? ZONES_16 : ZONES_6;
    const levels = {};
    for (const key of keys) {
        let level = 0;
        if (data && data.coverage && key in data.coverage) {
            level = data.coverage[key] / 100;
        } else if (data && data.seconds && data.targets
            && key in data.seconds && data.targets[key] > 0) {
            level = data.seconds[key] / data.targets[key];
        }
        levels[key] = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    }
    return levels;
}

/**
 * Total coverage 0-100: the integration's coverage_pct when present, else from
 * the targets, else from the coverage values, else null. toLayout drops
 * coveragePct when it converts 16 -> 6, so the card's own calc applies there.
 */
export function totalCoveragePct(data) {
    if (!data) return null;
    if (Number.isFinite(data.coveragePct)) return clampPct(data.coveragePct);
    const seconds = data.seconds || {};
    const targets = data.targets || {};
    const withTarget = Object.keys(targets).filter((k) => targets[k] > 0);
    if (withTarget.length) {
        const done = sum(withTarget.map((k) => Math.min(seconds[k] || 0, targets[k])));
        const total = sum(withTarget.map((k) => targets[k]));
        return clampPct(Math.round((100 * done) / total));
    }
    const values = Object.values(data.coverage || {});
    if (values.length) return clampPct(Math.round(sum(values) / values.length));
    return null;
}

/**
 * The zone keys of the layout, in canonical order, whose coverage is below
 * `fraction` of the target. Coverage is the coverage value, else seconds over
 * target (max 100). Zones with neither are skipped. [] for unusable data.
 * Prefers per-zone coverage where totalCoveragePct prefers targets; both
 * agree on integration data.
 */
export function missedZones(data, fraction = 0.5) {
    if (!data || (data.layout !== 6 && data.layout !== 16)) return [];
    const f = Number.isFinite(fraction) ? fraction : 0.5;
    const cov = data.coverage || {};
    const seconds = data.seconds || {};
    const targets = data.targets || {};
    const keys = data.layout === 16 ? ZONES_16 : ZONES_6;
    return keys.filter((key) => {
        let pct = null;
        if (Number.isFinite(cov[key])) pct = cov[key];
        else if (targets[key] > 0) pct = Math.min(100, ((seconds[key] || 0) / targets[key]) * 100);
        return pct !== null && pct < f * 100;
    });
}

/** Whether the total coverage reaches `thresholdPct` (clamped 1-100, default 100). */
export function isZoneComplete(data, thresholdPct = 100) {
    const total = totalCoveragePct(data);
    if (!Number.isFinite(total)) return false;
    const n = thresholdPct === null || thresholdPct === '' ? NaN : Number(thresholdPct);
    const t = Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : 100;
    return total >= t;
}

/**
 * Label parts for a live sensor state, or null for anything else:
 * - single zone: { base, surface } (base a 6-zone key, surface 'outer' |
 *   'chewing' | 'inner', or null for 6-zone keys);
 * - both jaws: { base: 'right' | 'left' | 'front', surface: 'outer' | null,
 *   bothJaws: true } (surface null for the 6-layout states);
 * - out_of_mouth: { outOfMouth: true }.
 */
export function zoneLabelParts(state) {
    if (state === 'out_of_mouth') return { outOfMouth: true };
    const both = bothInfo(state);
    if (both) return { base: both.side, surface: both.surface, bothJaws: true };
    const base = zoneBase(state);
    if (!base) return null;
    return { base, surface: zoneSurface(state) };
}

/**
 * Every zone key to highlight for the state in the displayed layout (6 or 16),
 * as an array: [] for out_of_mouth, unknown states or other layouts. A
 * both-jaw state gives its upper and lower zone. In layout 16 only the 16
 * both-jaw states count; in layout 6 both layouts' both-jaw states count.
 */
export function activeZones(state, layout) {
    const both = bothInfo(state);
    if (both) {
        if (layout === 6) return [`upper_${both.side}`, `lower_${both.side}`];
        if (layout === 16 && Object.hasOwn(BOTH_16, state)) {
            return [`upper_${both.side}_outer`, `lower_${both.side}_outer`];
        }
        return [];
    }
    const one = activeZone(state, layout);
    return one ? [one] : [];
}

/** The single zone key to highlight for the state in this layout, or null (null for both-jaw states; use activeZones). */
export function activeZone(state, layout) {
    if (typeof state !== 'string') return null;
    if (layout === 6) return zoneBase(state);
    if (layout === 16) return SET_16.has(state) ? state : null;
    return null;
}

/** The zone keys with any high-pressure time. */
export function highPressureZones(data) {
    const out = new Set();
    const map = (data && data.highPressure) || {};
    for (const key of Object.keys(map)) if (map[key] > 0) out.add(key);
    return out;
}

/** Whether the card shows the zone guide for this config and sensor. */
export function isZoneGuideOn(config, stateObj) {
    if (!stateObj) return false;
    const cfg = config || {};
    if (cfg.zone_guide === false || cfg.tooth_style === 'none') return false;
    return parseZoneData(stateObj.attributes) !== null;
}
