// The zone guide in the tooth drawing.
//
// zone-state.test.mjs covers the pure maths. This file proves the card wires
// it up: the guide replaces the sector colouring only while a session is live
// or its recap is up, only when the brushing_zone sensor says it can, and a
// device without the sensor renders exactly as before.
//
// The classes and styles of the zone groups are bound through lit directives,
// which markup() does not print, so zoneGroups() reads them off the template.

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadCard } from './helpers/replay.mjs';
import { markup } from './helpers/markup.mjs';

const isTemplate = (v) => v !== null && typeof v === 'object' && '_$litType$' in v;

/** { 'zone-ur': { classes: [...], style } } for every zone group in a render. */
function zoneGroups(result, out = {}) {
    if (Array.isArray(result)) {
        result.forEach((r) => zoneGroups(r, out));
        return out;
    }
    if (!isTemplate(result)) return out;
    const { strings, values } = result;
    let id = null;
    strings.forEach((part, i) => {
        const ids = [...part.matchAll(/id="(zone-\w+)"/g)];
        if (ids.length) id = ids[ids.length - 1][1];
        if (i >= values.length) return;
        const value = values[i];
        if (id && /class="$/.test(part) && value && value.values) {
            out[id] = out[id] || { classes: [], style: '' };
            out[id].classes = Object.entries(value.values[0]).filter(([, on]) => on).map(([k]) => k);
        } else if (id && /style="$/.test(part)) {
            out[id] = out[id] || { classes: [], style: '' };
            out[id].style = typeof value === 'string' ? value : '';
        } else {
            zoneGroups(value, out);
        }
    });
    return out;
}

const ZONE_ATTRS = {
    zone_schema: 1,
    zone_layout: 6,
    zone_seconds: {},
    zone_coverage_pct: { upper_right: 100, upper_left: 40 },
    zone_target_seconds: {},
    zone_high_pressure_seconds: {},
};

function oralbHass({ status = 'running', duration = '40', zone, pressure, lastSession } = {}) {
    const entity = (id, translation_key) => ({
        entity_id: id, device_id: 'dev1', platform: 'oralb_live', translation_key,
    });
    const entities = {
        'sensor.io_toothbrush_state': entity('sensor.io_toothbrush_state', 'toothbrush_state'),
        'sensor.io_brushing_time': entity('sensor.io_brushing_time', 'brushing_time'),
    };
    const states = {
        'sensor.io_toothbrush_state': { state: status, attributes: {}, last_changed: null },
        'sensor.io_brushing_time': { state: duration, attributes: {}, last_changed: null },
    };
    if (zone) {
        entities['sensor.io_zone'] = entity('sensor.io_zone', 'brushing_zone');
        states['sensor.io_zone'] = {
            state: zone.state ?? 'upper_left',
            attributes: zone.raw ? {} : { ...ZONE_ATTRS, ...(zone.attributes || {}) },
            last_changed: null,
        };
    }
    if (pressure) {
        entities['sensor.io_pressure'] = entity('sensor.io_pressure', 'pressure_state');
        states['sensor.io_pressure'] = { state: pressure, attributes: {}, last_changed: null };
    }
    if (lastSession) {
        entities['sensor.io_last_session'] = entity('sensor.io_last_session', 'last_session');
        states['sensor.io_last_session'] = {
            state: lastSession.state ?? new Date(Date.now() - 194 * 1000).toISOString(),
            attributes: { duration_seconds: 134, source: 'direct_brush', ...lastSession },
            last_changed: null,
        };
    }
    return {
        language: 'en',
        locale: { language: 'en' },
        devices: { dev1: { id: 'dev1', name: 'Oral-B iO', manufacturer: 'Oral-B', config_entries: ['ce1'] } },
        entities,
        states,
        callWS: async () => ({}),
    };
}

/** Feed readings through a card; returns it with the markup and zone groups of the last. */
async function run(readings, config = {}) {
    const Card = await loadCard();
    const el = new Card();
    el.requestUpdate = () => {};
    el.setConfig({
        type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false, ...config,
    });
    let result;
    for (const reading of readings) {
        el.hass = oralbHass(reading);
        result = el.render();
    }
    return { el, text: markup(result), groups: zoneGroups(result) };
}

const live = (extra = {}) => [{ status: 'running', zone: {}, ...extra }];
const level = (g) => /--tb-zone-level: (\d+)%/.exec(g.style)?.[1];
const NO_GUIDE = /zone-guide|--tb-zone-level|zone-coverage/;
const noStyles = (groups) => Object.values(groups).filter((g) => g.style);

describe('the zone guide while brushing', () => {
    test('a device without the sensor is drawn as before', async () => {
        const { text, groups } = await run([{ status: 'running' }]);
        assert.doesNotMatch(text, NO_GUIDE);
        assert.deepEqual(noStyles(groups), []);
    });

    test('each zone is filled by its level and the live one is marked', async () => {
        const { text, groups } = await run(live());
        assert.equal(level(groups['zone-ur']), '100');
        assert.equal(level(groups['zone-ul']), '40');
        assert.equal(level(groups['zone-lf']), '0');
        assert.ok(groups['zone-ul'].classes.includes('zone-live'));
        assert.ok(!groups['zone-ur'].classes.includes('zone-live'));
        for (const g of Object.values(groups)) {
            assert.ok(g.classes.includes('zone-guide'));
            assert.ok(!g.classes.includes('done') && !g.classes.includes('brushing'));
        }
        // No targets, so the total is the mean of the reported zones: (100 + 40) / 2.
        assert.match(text, /Coverage 70 %/);
    });

    test('the six-sector drawing is used whatever num_sectors says', async () => {
        const { groups } = await run(live(), { num_sectors: 4 });
        assert.deepEqual(Object.keys(groups).sort(),
            ['zone-lf', 'zone-ll', 'zone-lr', 'zone-uf', 'zone-ul', 'zone-ur']);
    });

    test('an unknown schema, a missing one, or an opt-out leaves the drawing alone', async () => {
        for (const [attributes, config] of [
            [{ zone_schema: 2 }, {}],
            [{ zone_schema: undefined }, {}],
            [{}, { zone_guide: false }],
            [{}, { tooth_style: 'none' }],
        ]) {
            const { text } = await run(live({ zone: { attributes } }), config);
            assert.doesNotMatch(text, NO_GUIDE, JSON.stringify([attributes, config]));
        }
    });

    test('the live zone turns red while pressure is high', async () => {
        const hard = await run(live({ pressure: 'on' }));
        assert.ok(hard.groups['zone-ul'].classes.includes('zone-pressure'));
        assert.ok(!hard.groups['zone-ur'].classes.includes('zone-pressure'));
        const fine = await run(live({ pressure: 'off' }));
        assert.ok(!fine.groups['zone-ul'].classes.includes('zone-pressure'));
    });

    test('16-zone data is drawn merged to the six zones when zone_layout is 6', async () => {
        const { groups } = await run(live({
            zone: {
                state: 'upper_right_chewing',
                attributes: {
                    zone_layout: 16,
                    zone_seconds: { upper_right_outer: 5, upper_right_chewing: 5, upper_right_inner: 5 },
                    zone_target_seconds: {
                        upper_right_outer: 10, upper_right_chewing: 10, upper_right_inner: 10,
                    },
                    zone_coverage_pct: {},
                },
            },
        }), { zone_layout: 6 });
        assert.equal(level(groups['zone-ur']), '50');
        assert.ok(groups['zone-ur'].classes.includes('zone-live'));
    });
});

describe('the zone guide in the recap', () => {
    const RECORD = {
        zone_layout: 6,
        zone_coverage_pct: { upper_right: 100, lower_left: 60 },
        zone_high_pressure_seconds: { lower_left: 2 },
    };
    // The live sensor is zeroed once the session is over.
    const ZEROED = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    const finished = (lastSession) => [
        { status: 'running', duration: '134', zone: {}, lastSession: { duration_seconds: 1 } },
        { status: 'post_brushing_summary', duration: '134', zone: ZEROED, lastSession },
    ];

    test('the record\'s zones are drawn and the hard-brushed ones marked', async () => {
        const { el, text, groups } = await run(finished(RECORD));
        assert.equal(el._completed, true);
        assert.equal(level(groups['zone-ur']), '100');
        assert.equal(level(groups['zone-ll']), '60');
        assert.ok(groups['zone-ll'].classes.includes('zone-mark'));
        assert.ok(!groups['zone-ur'].classes.includes('zone-mark'));
        assert.ok(Object.values(groups).every((g) => !g.classes.includes('zone-live')));
        assert.match(text, /Coverage 80 %/);
    });

    test('an unavailable sensor does not stop the recap', async () => {
        const { groups, text } = await run([
            { status: 'running', duration: '134', zone: {}, lastSession: { duration_seconds: 1 } },
            {
                status: 'post_brushing_summary', duration: '134',
                zone: { state: 'unavailable', raw: true }, lastSession: RECORD,
            },
        ]);
        assert.equal(level(groups['zone-ll']), '60');
        assert.match(text, /Coverage 80 %/);
    });

    test('a record of an earlier session is not drawn', async () => {
        const { el, text, groups } = await run([
            { status: 'running', duration: '134', zone: {}, lastSession: { duration_seconds: 1 } },
            {
                status: 'post_brushing_summary', duration: '134', zone: ZEROED,
                lastSession: { ...RECORD, state: new Date(Date.now() - 3600 * 1000).toISOString() },
            },
        ]);
        assert.equal(el._completed, true);
        assert.doesNotMatch(text, NO_GUIDE);
        assert.deepEqual(noStyles(groups), []);
    });

    test('a record without zone data keeps today\'s recap', async () => {
        const { el, text, groups } = await run(finished({}));
        assert.equal(el._completed, true);
        assert.doesNotMatch(text, NO_GUIDE);
        assert.deepEqual(noStyles(groups), []);
    });
});

describe('the zone guide when idle', () => {
    test('nothing is shown without a session or a recap', async () => {
        const { text, groups } = await run([{ status: 'idle', duration: '0', zone: {} }]);
        assert.doesNotMatch(text, NO_GUIDE);
        assert.deepEqual(noStyles(groups), []);
    });
});

// The 16-zone drawing: every band is a path with data-zone, its classes and
// its level bound through lit, so bands() reads them off the template.
function bands(result, out = {}) {
    if (Array.isArray(result)) {
        result.forEach((r) => bands(r, out));
        return out;
    }
    if (!isTemplate(result)) return out;
    const { strings, values } = result;
    let key = null;
    strings.forEach((part, i) => {
        if (i >= values.length) return;
        const value = values[i];
        if (/data-zone="$/.test(part)) {
            key = value;
            out[key] = { classes: [], style: '' };
        } else if (key && /class="$/.test(part) && value && value.values) {
            out[key].classes = Object.entries(value.values[0]).filter(([, on]) => on).map(([k]) => k);
        } else if (key && /style="$/.test(part)) {
            out[key].style = typeof value === 'string' ? value : '';
        } else {
            bands(value, out);
        }
    });
    return out;
}

async function run16(readings, config = {}) {
    const Card = await loadCard();
    const el = new Card();
    el.requestUpdate = () => {};
    el.setConfig({
        type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false, ...config,
    });
    let result;
    for (const reading of readings) {
        el.hass = oralbHass(reading);
        result = el.render();
    }
    return { text: markup(result), bands: bands(result), groups: zoneGroups(result) };
}

describe('the 16-zone guide', () => {
    const SIXTEEN = (extra = {}) => ({
        state: 'upper_right_inner',
        attributes: {
            zone_layout: 16,
            zone_seconds: { upper_right_outer: 10, upper_right_chewing: 5, upper_left_inner: 2 },
            zone_target_seconds: {
                upper_right_outer: 10, upper_right_chewing: 10, upper_right_inner: 10,
                upper_left_inner: 10, lower_front_outer: 10,
            },
            zone_coverage_pct: {},
            ...extra,
        },
    });

    test('draws 12 quadrant bands and 4 front bands, each at its own level', async () => {
        const { bands: b, groups } = await run16(live({ zone: SIXTEEN() }));
        const keys = Object.keys(b);
        assert.equal(keys.length, 16);
        assert.equal(keys.filter((k) => k.endsWith('_chewing')).length, 4);
        assert.equal(keys.filter((k) => /_front_(outer|inner)$/.test(k)).length, 4);
        assert.deepEqual(groups, {});
        assert.equal(level(b.upper_right_outer), '100');
        assert.equal(level(b.upper_right_chewing), '50');
        assert.equal(level(b.upper_right_inner), '0');
        assert.equal(level(b.upper_left_inner), '20');
        assert.equal(level(b.lower_front_outer), '0');
        for (const band of Object.values(b)) assert.ok(band.classes.includes('zone-band'));
    });

    test('a sensor naming a whole zone lights all its bands', async () => {
        const { bands: b } = await run16(live({ zone: { ...SIXTEEN(), state: 'upper_right' } }));
        const liveKeys = Object.keys(b).filter((k) => b[k].classes.includes('zone-live'));
        assert.deepEqual(liveKeys.sort(),
            ['upper_right_chewing', 'upper_right_inner', 'upper_right_outer']);
    });

    test('only the live band is marked live, and red under pressure', async () => {
        const { bands: b } = await run16(live({ zone: SIXTEEN(), pressure: 'on' }));
        const liveKeys = Object.keys(b).filter((k) => b[k].classes.includes('zone-live'));
        assert.deepEqual(liveKeys, ['upper_right_inner']);
        assert.ok(b.upper_right_inner.classes.includes('zone-pressure'));
        const calm = await run16(live({ zone: SIXTEEN(), pressure: 'off' }));
        assert.ok(!calm.bands.upper_right_inner.classes.includes('zone-pressure'));
    });

    test('a band is marked in the recap from its high-pressure seconds', async () => {
        const record = {
            zone_layout: 16,
            zone_coverage_pct: { upper_right_outer: 100, lower_left_chewing: 60 },
            zone_high_pressure_seconds: { lower_left_chewing: 3 },
        };
        const zeroed = { attributes: { zone_layout: 16, zone_coverage_pct: {}, zone_seconds: {} } };
        const { bands: b } = await run16([
            { status: 'running', duration: '134', zone: {}, lastSession: { duration_seconds: 1 } },
            { status: 'post_brushing_summary', duration: '134', zone: zeroed, lastSession: record },
        ]);
        assert.equal(Object.keys(b).length, 16);
        assert.equal(level(b.lower_left_chewing), '60');
        assert.ok(b.lower_left_chewing.classes.includes('zone-mark'));
        assert.ok(!b.upper_right_outer.classes.includes('zone-mark'));
    });

    test('config zone_layout 6 merges the 16 zones to the six groups', async () => {
        const { bands: b, groups } = await run16(live({ zone: SIXTEEN() }), { zone_layout: 6 });
        assert.deepEqual(b, {});
        assert.equal(Object.keys(groups).length, 6);
        assert.ok(groups['zone-ur'].classes.includes('zone-live'));
    });

    test('six-zone data stays six groups with no bands', async () => {
        const { text, bands: b, groups } = await run16(live());
        assert.deepEqual(b, {});
        assert.equal(Object.keys(groups).length, 6);
        assert.doesNotMatch(text, /tb-zclip|data-zone/);
    });
});
