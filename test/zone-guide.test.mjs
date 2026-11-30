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
            state: lastSession.state ?? new Date(Date.now() - 150 * 1000).toISOString(),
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
        { status: 'running', duration: '134', zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } }, lastSession: { duration_seconds: 1 } },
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
            { status: 'running', duration: '134', zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } }, lastSession: { duration_seconds: 1 } },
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
        // The earlier record is not drawn; what the card watched stands in.
        assert.doesNotMatch(text, /Coverage 80 %/);
        assert.notEqual(level(groups["zone-ll"]), "60");
        assert.match(text, /Coverage 70 %/);
    });

    const TIMER_TEXT = /sextant|quadrant|stopped early|complete!/i;
    const SEGMENTS = /progress-seg/;
    const RECORD_16 = {
        zone_layout: 16,
        zone_coverage_pct: { upper_right_outer: 100, lower_left_inner: 60 },
        zone_high_pressure_seconds: {},
    };
    const noData = (lastSession, extra = {}) => [
        { status: 'running', duration: '134', lastSession: { duration_seconds: 1 },
            zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } }, ...extra },
        { status: 'post_brushing_summary', duration: '134', zone: ZEROED, lastSession, ...extra },
    ];

    test('a record without zone data, and nothing watched, says the brushing finished', async () => {
        const { el, text, groups } = await run(noData({}));
        assert.equal(el._completed, true);
        assert.doesNotMatch(text, NO_GUIDE);
        assert.deepEqual(noStyles(groups), []);
        assert.match(text, /Brushing finished/);
        assert.doesNotMatch(text, TIMER_TEXT);
    });

    test('a short session without zone data is not called aborted or counted in sextants', async () => {
        const state = new Date(Date.now() - 40 * 1000).toISOString();
        const { el, text } = await run([
            { status: 'running', duration: '30', lastSession: { duration_seconds: 1 },
                zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } } },
            { status: 'post_brushing_summary', duration: '30', zone: ZEROED,
                lastSession: { state, duration_seconds: 30 } },
        ]);
        assert.equal(el._completed, true);
        assert.match(text, /Brushing finished/);
        assert.doesNotMatch(text, TIMER_TEXT);
        assert.doesNotMatch(text, /\d+ of \d+/);
    });

    test('a 16-zone record shows its coverage and no sextants', async () => {
        const { text } = await run(finished(RECORD_16));
        assert.match(text, /Coverage 80 %/);
        assert.doesNotMatch(text, /sextant|quadrant/i);
    });

    test('a 16-zone recap ignores a timer of six sectors', async () => {
        const { text } = await run(finished(RECORD_16), { num_sectors: 6 });
        assert.match(text, /Coverage 80 %/);
        assert.doesNotMatch(text, /sextant|quadrant/i);
    });

    test('after a reload the recap is built from the record', async () => {
        // A fresh card whose first reading is already the finished session:
        // nothing was watched, and the session is worked out from the reading.
        const Card = await loadCard();
        const el = new Card();
        el.requestUpdate = () => {};
        el.setConfig({
            type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false,
            device_recap: false,
        });
        el.hass = oralbHass({
            status: 'post_brushing_summary', duration: '134', zone: ZEROED, lastSession: RECORD_16,
        });
        let text = markup(el.render());
        assert.equal(el._completedSource, 'reading');
        assert.deepEqual(el._zoneWatched ?? null, null);
        assert.match(text, /Coverage 80 %/);
        assert.doesNotMatch(text, /sextant|quadrant/i);
        // The same for a recap rebuilt from history.
        el._completedSource = 'history';
        text = markup(el.render());
        assert.match(text, /Coverage 80 %/);
        assert.doesNotMatch(text, /sextant|quadrant/i);
    });

    test('after a reload a record without zones says the brushing finished', async () => {
        const Card = await loadCard();
        const el = new Card();
        el.requestUpdate = () => {};
        el.setConfig({
            type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false,
            device_recap: false,
        });
        el.hass = oralbHass({
            status: 'post_brushing_summary', duration: '134', zone: ZEROED, lastSession: {},
        });
        const text = markup(el.render());
        assert.match(text, /Brushing finished/);
        assert.doesNotMatch(text, TIMER_TEXT);
    });

    test('zone mode with no zone data draws one plain fill, not timer steps', async () => {
        const { text } = await run(noData({}));
        assert.equal((text.match(/progress-seg/g) || []).length, 1);
        assert.doesNotMatch(text, /\/ \d+:\d\d/);
    });

    test('a live session in zone mode without zone data keeps a plain bar and the elapsed time', async () => {
        const { text } = await run([{ status: 'running', duration: '40', zone: { raw: true } }]);
        assert.equal((text.match(/progress-seg/g) || []).length, 1);
        assert.match(text, /progress-fill/);
        assert.match(text, /<span>0:40<\/span>/);
        assert.doesNotMatch(text, /\/ \d+:\d\d/);
        assert.doesNotMatch(text, /status-sub/);
    });

    test('without the zone sensor the old recap text is unchanged', async () => {
        const plain = [
            { status: 'running', duration: '134' },
            { status: 'post_brushing_summary', duration: '134' },
        ];
        const { text } = await run(plain);
        assert.match(text, /All \d (sextants|quadrants) finished/);
        assert.doesNotMatch(text, /Brushing finished/);
    });

    test('with zone_guide off the old recap text is unchanged', async () => {
        for (const config of [{ zone_guide: false }, { tooth_style: 'none' }]) {
            const { text } = await run(finished(RECORD_16), config);
            assert.match(text, /All \d (sextants|quadrants) finished/, JSON.stringify(config));
            assert.doesNotMatch(text, /Brushing finished/);
        }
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
            { status: 'running', duration: '134', zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } }, lastSession: { duration_seconds: 1 } },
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

describe('the zone guide progress bar, badge and labels', () => {
    const REC6 = (cov) => ({ zone_layout: 6, zone_coverage_pct: cov });
    const REC16 = (cov) => ({ zone_layout: 16, zone_coverage_pct: cov });
    const ZEROED6 = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    const ZEROED16 = { attributes: { zone_layout: 16, zone_coverage_pct: {}, zone_seconds: {} } };
    const finished = (lastSession, zeroed = ZEROED6) => [
        { status: 'running', duration: '134', zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } }, lastSession: { duration_seconds: 1 } },
        { status: 'post_brushing_summary', duration: '134', zone: zeroed, lastSession },
    ];
    const segs = (text) => (text.match(/class="progress-seg"/g) || []).length;
    const widths = (text) => [...text.matchAll(/class="progress-fill" style="width: (\d+)%/g)].map((m) => m[1]);

    test('live: one continuous bar filled by coverage, coverage % on the right', async () => {
        for (const [zone, expected] of [
            [{ state: 'upper_left', attributes: { zone_coverage_pct: { upper_right: 60, upper_left: 80 } } }, '70'],
            [{ state: 'upper_right_inner', attributes: { zone_layout: 16,
                zone_coverage_pct: { upper_right_outer: 40, upper_right_inner: 60 } } }, '50'],
        ]) {
            const { text } = await run(live({ zone, duration: '10' }));
            assert.equal(segs(text), 1);
            assert.deepEqual(widths(text), [expected]);
            assert.match(text, new RegExp(`<span>\\s*${expected}%\\s*</span>`));
        }
    });

    test('recap: one bar at the coverage, complete at the default 100', async () => {
        const { text } = await run(finished(REC6({ upper_right: 100, lower_left: 100 })));
        assert.equal(segs(text), 1);
        assert.deepEqual(widths(text), ['100']);
        assert.match(text, /Brushing complete!/);
        assert.match(text, /Coverage 100 %/);
        assert.doesNotMatch(text, /Missed|quadrant|sextant/i);
        const near = await run(finished(REC6({ upper_right: 100, lower_left: 90 })));
        assert.doesNotMatch(near.text, /Brushing complete!/);
        assert.match(near.text, /Coverage 95 %/);
    });

    test('recap: the threshold comes from zone_complete_pct', async () => {
        const rec = REC6({ upper_right: 100, lower_left: 60 });
        const strict = await run(finished(rec));
        assert.doesNotMatch(strict.text, /Brushing complete!/);
        const loose = await run(finished(rec), { zone_complete_pct: 80 });
        assert.match(loose.text, /Brushing complete!/);
        const stricter = await run(finished(REC6({ upper_right: 100, lower_left: 90 })),
            { zone_complete_pct: 100 });
        assert.doesNotMatch(stricter.text, /Brushing complete!/);
    });

    test('recap below the threshold names the missed zones (6 zones)', async () => {
        const { text } = await run(finished(REC6({ upper_right: 100, lower_left: 30, upper_left: 20 })));
        assert.equal(segs(text), 1);
        assert.match(text, /Coverage 50 %/);
        assert.match(text, /Missed: Upper left, Lower left/);
        assert.doesNotMatch(text, /Brushing complete!|quadrant|sextant/i);
    });

    test('recap below the threshold names the missed zones (16 zones, composed)', async () => {
        const { text } = await run16(finished(
            REC16({ upper_right_outer: 100, lower_left_chewing: 20, upper_left_inner: 10 }), ZEROED16));
        assert.match(text, /Coverage 43 %/);
        assert.match(text, /Missed: Upper left inner, Lower left chewing/);
    });

    test('recap below the threshold with nothing under half says all touched', async () => {
        const { text } = await run(finished(REC6({ upper_right: 100, lower_left: 60 })));
        assert.match(text, /Coverage 80 %/);
        assert.doesNotMatch(text, /Missed:/);
        assert.match(text, /Every zone brushed/);
    });

    test('the timer success sector does not complete a live zone session', async () => {
        const { text } = await run(live({ zone: { state: 'upper_left' } }));
        assert.doesNotMatch(text, /Brushing complete!|sextant|quadrant/i);
    });

    test('the live label follows the zone sensor, not the sector entity', async () => {
        const sectorHass = (zoneState, attributes = {}) => {
            const h = oralbHass({ status: 'running', zone: { state: zoneState, attributes } });
            h.entities['sensor.io_sector'] = {
                entity_id: 'sensor.io_sector', device_id: 'dev1', platform: 'oralb_live',
                translation_key: 'brushing_sector',
            };
            h.states['sensor.io_sector'] = { state: 'upper_left', attributes: {}, last_changed: null };
            return h;
        };
        const Card = await loadCard();
        const el = new Card();
        el.requestUpdate = () => {};
        el.setConfig({ type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false });
        const sub = (h) => { el.hass = h; return markup(el.render()); };
        assert.match(sub(sectorHass('lower_right')), /status-sub">\s*Lower right\s*</);
        assert.match(sub(sectorHass('lower_left')), /status-sub">\s*Lower left\s*</);
        assert.match(sub(sectorHass('lower_left_inner', { zone_layout: 16 })),
            /status-sub">\s*Lower left inner\s*</);
        const out = sub(sectorHass('out_of_mouth'));
        assert.match(out, /status-sub">\s*Out of mouth\s*</);
    });

    test('non-zone and zone_guide:false keep segments and quadrant texts', async () => {
        const plain = await run([{ status: 'running', duration: '40' }]);
        assert.ok(segs(plain.text) > 1);
        const off = await run(live(), { zone_guide: false });
        assert.ok(segs(off.text) > 1);
        const aborted = await run(finished({}), { zone_guide: false });
        assert.match(aborted.text, /quadrants|sextants/i);
    });
});

describe('zone guide review fixes', () => {
    const ZEROED6 = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    const finished = (lastSession) => [
        { status: 'running', duration: '134', zone: { attributes: { zone_coverage_pct: {}, zone_seconds: {} } }, lastSession: { duration_seconds: 1 } },
        { status: 'post_brushing_summary', duration: '134', zone: ZEROED6, lastSession },
    ];
    test('a string zone_complete_pct from YAML is honoured', async () => {
        const rec = { zone_layout: 6, zone_coverage_pct: { upper_right: 100, lower_left: 60 } };
        const { text } = await run(finished(rec), { zone_complete_pct: '80' });
        assert.match(text, /Brushing complete!/);
    });
    test('a recap with a layout but no usable coverage keeps the old badge', async () => {
        const { text } = await run(finished({ zone_layout: 6, zone_coverage_pct: {} }));
        assert.doesNotMatch(text, NO_GUIDE);
        assert.doesNotMatch(text, /Every zone brushed|Coverage 0/);
    });
    test('16 zones with a whole-zone sensor state label just the base', async () => {
        const { text } = await run(live({ zone: { state: 'upper_left', attributes: {
            zone_layout: 16, zone_seconds: { upper_left_inner: 2 },
            zone_target_seconds: { upper_left_inner: 10 } } } }));
        assert.match(text, /status-sub">\s*Upper left\s*</);
    });
});

describe('the recap the card worked out itself (no record yet)', () => {
    const ZEROED6 = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    const watched = (config) => run([
        { status: 'running', duration: '120', zone: { state: 'upper_left', attributes: {
            zone_coverage_pct: { upper_right: 100, upper_left: 20 } } } },
        { status: 'post_brushing_summary', duration: '120', zone: ZEROED6 },
    ], config);
    test('shows coverage and missed zones, never quadrant text', async () => {
        const { el, text } = await watched();
        assert.ok(!el._completedSource || el._completedSource === 'reading');
        assert.match(text, /Coverage 60 %/);
        assert.match(text, /Missed: Upper left/);
        assert.match(text, /done-age/);
        assert.doesNotMatch(text, /quadrant|sextant|stopped early/i);
    });
    test('zone_guide: false keeps the old badge', async () => {
        const { text } = await watched({ zone_guide: false });
        assert.match(text, /quadrants|sextants/i);
    });
});

describe('the watched zones stand in only for the session they belong to', () => {
    const ZEROED6 = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    const LIVE = { state: 'upper_left', attributes: {
        zone_coverage_pct: { upper_right: 100, upper_left: 20 } } };
    async function play(steps, config = {}) {
        const Card = await loadCard();
        const el = new Card();
        el.requestUpdate = () => {};
        el.setConfig({ type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false, ...config });
        const realNow = Date.now;
        let offset = 0;
        Date.now = () => realNow() + offset;
        let result;
        try {
            for (const { advance = 0, ...reading } of steps) {
                offset += advance * 1000;
                el.hass = oralbHass(reading);
                result = el.render();
            }
        } finally { Date.now = realNow; }
        return { el, text: markup(result) };
    }
    const SESSION = [
        { status: 'running', duration: '120', zone: LIVE },
        { status: 'post_brushing_summary', duration: '120', zone: ZEROED6 },
    ];

    test('baseline: the watched session shows its coverage', async () => {
        const { text } = await play(SESSION);
        assert.match(text, /Coverage 60 %/);
    });

    test('values watched long before the recap are not used (reconnect)', async () => {
        const { text } = await play([SESSION[0], { ...SESSION[1], advance: 600 }]);
        assert.doesNotMatch(text, /Coverage|Missed:/);
        assert.match(text, /Brushing finished/);
        assert.doesNotMatch(text, /quadrant|sextant/i);
    });

    test('a device change clears the watched zones', async () => {
        const { el } = await play(SESSION);
        assert.ok(el._zoneWatched);
        el.setConfig({ type: 'custom:toothbrush-card', device_id: 'dev2' });
        assert.equal(el._zoneWatched, null);
    });

    test('a sensor that goes unavailable at the end keeps the session coverage', async () => {
        const { text } = await play([
            SESSION[0],
            { status: 'running', duration: '121', zone: { state: 'unavailable', raw: true } },
            SESSION[1],
        ]);
        assert.match(text, /Coverage 60 %/);
    });

    test('a matching record without zone data keeps the watched badge', async () => {
        const { el, text } = await play([
            { ...SESSION[0], lastSession: { duration_seconds: 1 } },
            { ...SESSION[1], lastSession: {} },
        ]);
        assert.equal(el._completedSource, 'device');
        assert.match(text, /Coverage 60 %/);
        assert.doesNotMatch(text, /quadrants|sextants/i);
    });
});

describe('the watched zones through a fumble and a late tail sample', () => {
    const ZEROED6 = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    const A = { state: 'upper_left', attributes: {
        zone_coverage_pct: { upper_right: 100, upper_left: 20 } } };
    const FUMBLE = { state: 'lower_left', attributes: { zone_coverage_pct: { lower_left: 100 } } };
    async function play(steps) {
        const Card = await loadCard();
        const el = new Card();
        el.requestUpdate = () => {};
        el.setConfig({ type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false });
        const realNow = Date.now;
        let offset = 0;
        Date.now = () => realNow() + offset;
        let result;
        try {
            for (const { advance = 0, ...reading } of steps) {
                offset += advance * 1000;
                el.hass = oralbHass(reading);
                result = el.render();
            }
        } finally { Date.now = realNow; }
        return { el, text: markup(result) };
    }
    const SESSION_A = [
        { status: 'running', duration: '120', zone: A },
        { status: 'post_brushing_summary', duration: '120', zone: ZEROED6 },
    ];

    test('a fumble restores the earlier recap with the earlier coverage', async () => {
        const { el, text } = await play([
            ...SESSION_A,
            { status: 'running', duration: '3', zone: FUMBLE, advance: 10 },
            { status: 'post_brushing_summary', duration: '5', zone: ZEROED6, advance: 5 },
        ]);
        assert.equal(el._completedFromStash, true);
        assert.match(text, /Coverage 60 %/);
        assert.doesNotMatch(text, /Coverage 100 %/);
    });

    test('a late duration tail sample keeps the coverage badge', async () => {
        const { el, text } = await play([
            ...SESSION_A,
            { status: 'post_brushing_summary', duration: '122', zone: ZEROED6, advance: 2 },
        ]);
        assert.equal(el._completedSource, 'reading');
        assert.match(text, /Coverage 60 %/);
    });

    test('a session the card never watched, long after, gets no zone badge', async () => {
        const { text } = await play([
            ...SESSION_A,
            { status: 'post_brushing_summary', duration: '90', zone: ZEROED6, advance: 3600 },
        ]);
        assert.doesNotMatch(text, /Coverage|Missed:/);
    });
});

describe('two fumbles in a row', () => {
    const ZEROED6 = { attributes: { zone_coverage_pct: {}, zone_seconds: {} } };
    test('the earlier recap keeps its own coverage through both', async () => {
        const Card = await loadCard();
        const el = new Card();
        el.requestUpdate = () => {};
        el.setConfig({ type: 'custom:toothbrush-card', device_id: 'dev1', history_recap: false });
        const realNow = Date.now;
        let offset = 0;
        Date.now = () => realNow() + offset;
        let text;
        try {
            const fumble = (cov) => ({ state: 'lower_left', attributes: { zone_coverage_pct: { lower_left: cov } } });
            const steps = [
                { status: 'running', duration: '120', zone: { state: 'upper_left', attributes: {
                    zone_coverage_pct: { upper_right: 100, upper_left: 20 } } } },
                { status: 'post_brushing_summary', duration: '120', zone: ZEROED6 },
                { status: 'running', duration: '3', zone: fumble(100), advance: 10 },
                { status: 'post_brushing_summary', duration: '5', zone: ZEROED6, advance: 5 },
                { status: 'running', duration: '3', zone: fumble(100), advance: 5 },
                { status: 'post_brushing_summary', duration: '5', zone: ZEROED6, advance: 5 },
            ];
            for (const { advance = 0, ...reading } of steps) {
                offset += advance * 1000;
                el.hass = oralbHass(reading);
                text = markup(el.render());
            }
        } finally { Date.now = realNow; }
        assert.equal(el._completedFromStash, true);
        assert.match(text, /Coverage 60 %/);
        assert.doesNotMatch(text, /Coverage 100 %/);
    });
});

describe('both-jaw states, out of mouth and the integration total', () => {
    const live16 = (state, extra = {}) => live({ zone: { state, attributes: {
        zone_layout: 16, zone_coverage_pct: {}, zone_seconds: {}, ...extra } } });
    const liveKeys = (b) => Object.keys(b).filter((k) => b[k].classes.includes('zone-live')).sort();
    const sub = (text) => /status-sub">\s*([^<]*?)\s*</.exec(text)?.[1];
    const widths = (text) => [...text.matchAll(/class="progress-fill" style="width: (\d+)%/g)].map((m) => m[1]);

    test('16 zones: right_outer_both lights both outer bands and says so', async () => {
        const { bands: b, text } = await run16(live16('right_outer_both'));
        assert.deepEqual(liveKeys(b), ['lower_right_outer', 'upper_right_outer']);
        assert.equal(sub(text), 'Right outer, both jaws');
    });

    test('16 zones: front_outer_both lights both front outer bands', async () => {
        const { bands: b } = await run16(live16('front_outer_both'));
        assert.deepEqual(liveKeys(b), ['lower_front_outer', 'upper_front_outer']);
    });

    test('6 zones: right_both lights upper and lower right', async () => {
        const { groups, text } = await run(live({ zone: { state: 'right_both' } }));
        const lit = Object.keys(groups).filter((k) => groups[k].classes.includes('zone-live'));
        assert.deepEqual(lit.sort(), ['zone-lr', 'zone-ur']);
        assert.equal(sub(text), 'Right, both jaws');
    });

    test('16 forced to 6: front_outer_both lights the two front groups', async () => {
        const { groups, bands: b, text } = await run16(live16('front_outer_both'), { zone_layout: 6 });
        assert.deepEqual(b, {});
        const lit = Object.keys(groups).filter((k) => groups[k].classes.includes('zone-live'));
        assert.deepEqual(lit.sort(), ['zone-lf', 'zone-uf']);
        assert.equal(sub(text), 'Front, both jaws');
    });

    test('out_of_mouth shows its label and lights nothing', async () => {
        for (const [state, attrs] of [['out_of_mouth', {}], ['out_of_mouth', { zone_layout: 16, zone_seconds: {} }]]) {
            const r = await run16(live({ zone: { state, attributes: attrs } }));
            assert.equal(sub(r.text), 'Out of mouth');
            const lit = [...Object.values(r.bands), ...Object.values(r.groups)]
                .filter((g) => g.classes.includes('zone-live'));
            assert.equal(lit.length, 0);
        }
    });

    test('the coverage shown is the integration coverage_pct when present', async () => {
        const cov = { zone_coverage_pct: { upper_right: 100, upper_left: 40 } };
        const withPct = await run(live({ zone: { state: 'upper_left', attributes: { ...cov, coverage_pct: 77 } }, duration: '10' }));
        assert.deepEqual(widths(withPct.text), ['77']);
        const without = await run(live({ zone: { state: 'upper_left', attributes: cov }, duration: '10' }));
        assert.deepEqual(widths(without.text), ['70']);
    });

    test('coverage_pct is ignored when 16 zones are shown as 6', async () => {
        const attrs = { zone_layout: 16, coverage_pct: 12, zone_coverage_pct: { upper_right_outer: 100 } };
        const six = await run16(live({ zone: { state: 'upper_right_outer', attributes: attrs }, duration: '10' }), { zone_layout: 6 });
        assert.doesNotMatch(six.text, /progress-fill" style="width: 12%/);
        const same = await run16(live({ zone: { state: 'upper_right_outer', attributes: attrs }, duration: '10' }));
        assert.match(same.text, /progress-fill" style="width: 12%/);
    });
});

describe('zone locale keys', () => {
    test('every locale has the same keys as en', async () => {
        const fs = await import('node:fs');
        const dir = new URL('../src/locales/', import.meta.url);
        const keys = (n) => Object.keys(JSON.parse(fs.readFileSync(new URL(n, dir), 'utf8'))).sort();
        const en = keys('en.json');
        for (const n of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
            assert.deepEqual(keys(n), en, n);
        }
        for (const k of ['zone_out_of_mouth', 'zone_both_jaws', 'zone_both_jaws_surface',
            'zone_side_right', 'zone_side_left', 'zone_side_front']) assert.ok(en.includes(k), k);
    });
});
