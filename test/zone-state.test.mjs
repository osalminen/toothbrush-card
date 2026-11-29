// The zone guide's pure logic: key lists, attribute parsing, layout merging,
// levels, coverage and the live zone.

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    ZONE_SCHEMA, ZONES_6, ZONES_16, ZONE_GROUPS, zoneBase, zoneSurface,
    parseZoneData, toLayout, zoneLevels, totalCoveragePct, activeZone,
    highPressureZones, isZoneGuideOn, missedZones, isZoneComplete, zoneLabelParts,
} from '../src/zone-state.js';

const attrs16 = (over = {}) => ({
    zone_schema: 1,
    zone_layout: 16,
    zone_seconds: { upper_right_outer: 7.5, upper_right_chewing: 7.5, upper_right_inner: 3 },
    zone_target_seconds: {
        upper_right_outer: 7.5, upper_right_chewing: 7.5, upper_right_inner: 7.5,
    },
    zone_coverage_pct: {},
    zone_high_pressure_seconds: { upper_right_inner: 1.5 },
    ...over,
});

describe('key lists', () => {
    test('6 zones', () => {
        assert.equal(ZONE_SCHEMA, 1);
        assert.deepEqual(ZONES_6, [
            'upper_right', 'upper_left', 'lower_right', 'lower_left',
            'upper_front', 'lower_front',
        ]);
    });
    test('16 zones', () => {
        assert.equal(ZONES_16.length, 16);
        assert.deepEqual(ZONES_16.slice(0, 3),
            ['upper_right_outer', 'upper_right_chewing', 'upper_right_inner']);
        assert.deepEqual(ZONES_16.slice(12),
            ['upper_front_outer', 'upper_front_inner', 'lower_front_outer', 'lower_front_inner']);
        assert.equal(new Set(ZONES_16).size, 16);
    });
    test('groups', () => {
        assert.deepEqual(Object.keys(ZONE_GROUPS), ZONES_6);
        assert.equal(ZONE_GROUPS.lower_front, 'lf');
    });
});

describe('zoneBase / zoneSurface', () => {
    test('base', () => {
        assert.equal(zoneBase('upper_right_inner'), 'upper_right');
        assert.equal(zoneBase('upper_front_outer'), 'upper_front');
        assert.equal(zoneBase('upper_right'), 'upper_right');
        assert.equal(zoneBase('out_of_mouth'), null);
        assert.equal(zoneBase(null), null);
        assert.equal(zoneBase('upper_front_chewing'), null);
    });
    test('surface', () => {
        assert.equal(zoneSurface('lower_left_chewing'), 'chewing');
        assert.equal(zoneSurface('lower_front_inner'), 'inner');
        assert.equal(zoneSurface('lower_left'), null);
        assert.equal(zoneSurface(undefined), null);
    });
});

describe('parseZoneData', () => {
    test('valid 16', () => {
        const d = parseZoneData(attrs16());
        assert.equal(d.layout, 16);
        assert.equal(d.seconds.upper_right_inner, 3);
        assert.deepEqual(d.coverage, {});
        assert.equal(d.highPressure.upper_right_inner, 1.5);
    });
    test('schema must be the number 1', () => {
        for (const s of [undefined, 0, 2, '1', null]) {
            assert.equal(parseZoneData(attrs16({ zone_schema: s })), null);
        }
    });
    test('requireSchema false', () => {
        const a = attrs16();
        delete a.zone_schema;
        assert.equal(parseZoneData(a), null);
        assert.equal(parseZoneData(a, { requireSchema: false }).layout, 16);
    });
    test('bad layout and bad attrs', () => {
        for (const l of [5, 0, 'x', undefined, null]) {
            assert.equal(parseZoneData(attrs16({ zone_layout: l })), null);
        }
        assert.equal(parseZoneData(attrs16({ zone_layout: '6' })).layout, 6);
        for (const a of [null, undefined, 'x', 5, []]) assert.equal(parseZoneData(a), null);
    });
    test('junk values are dropped', () => {
        const d = parseZoneData({
            zone_schema: 1, zone_layout: 6,
            zone_seconds: {
                upper_right: 'abc', upper_left: -1, lower_right: null, lower_left: NaN,
                upper_front: [1], lower_front: 4, bogus: 3, upper_right_inner: 2,
            },
            zone_coverage_pct: 'nope',
            zone_target_seconds: [1, 2],
            zone_high_pressure_seconds: null,
        });
        assert.deepEqual(d.seconds, { lower_front: 4 });
        assert.deepEqual(d.coverage, {});
        assert.deepEqual(d.targets, {});
        assert.deepEqual(d.highPressure, {});
    });
});

describe('toLayout', () => {
    test('16 to 6 merges', () => {
        const d = parseZoneData(attrs16());
        const m = toLayout(d, 6);
        assert.equal(m.layout, 6);
        assert.equal(m.seconds.upper_right, 18);
        assert.equal(m.targets.upper_right, 22.5);
        assert.equal(m.coverage.upper_right, 80);
        assert.equal(m.highPressure.upper_right, 1.5);
        assert.equal(d.layout, 16);
        assert.equal(toLayout(d, '6').layout, 6);
    });
    test('merge without targets averages coverage', () => {
        const d = parseZoneData({
            zone_schema: 1, zone_layout: 16,
            zone_coverage_pct: { upper_left_outer: 100, upper_left_inner: 50 },
        });
        assert.equal(toLayout(d, 6).coverage.upper_left, 75);
    });
    test('auto, undefined, junk leave data alone', () => {
        const d = parseZoneData(attrs16());
        for (const w of ['auto', undefined, 16, '16', 'x', 7]) {
            const r = toLayout(d, w);
            assert.deepEqual(r, d);
            assert.notEqual(r, d);
        }
    });
    test('6 with wanted 16 stays 6', () => {
        const d = parseZoneData({ zone_schema: 1, zone_layout: 6, zone_seconds: { upper_left: 5 } });
        assert.deepEqual(toLayout(d, 16), d);
    });
});

describe('zoneLevels', () => {
    test('coverage, seconds/target, fallback and clamp', () => {
        const d = parseZoneData({
            zone_schema: 1, zone_layout: 6,
            zone_coverage_pct: { upper_right: 50 },
            zone_seconds: { upper_left: 11.25, lower_right: 99, upper_right: 22 },
            zone_target_seconds: { upper_left: 22.5, lower_right: 22.5, upper_right: 22.5 },
        });
        const l = zoneLevels(d);
        assert.deepEqual(Object.keys(l), ZONES_6);
        assert.equal(l.upper_right, 0.5);
        assert.equal(l.upper_left, 0.5);
        assert.equal(l.lower_right, 1);
        assert.equal(l.lower_left, 0);
    });
    test('16 keys', () => {
        assert.equal(Object.keys(zoneLevels(parseZoneData(attrs16()))).length, 16);
    });
});

describe('totalCoveragePct', () => {
    test('from targets', () => {
        assert.equal(totalCoveragePct(parseZoneData(attrs16())), 80);
    });
    test('from coverage mean', () => {
        const d = parseZoneData({
            zone_schema: 1, zone_layout: 6, zone_coverage_pct: { upper_right: 100, upper_left: 50 },
        });
        assert.equal(totalCoveragePct(d), 75);
    });
    test('null without data', () => {
        assert.equal(totalCoveragePct(parseZoneData({ zone_schema: 1, zone_layout: 6 })), null);
    });
});

describe('activeZone', () => {
    test('layout 6', () => {
        assert.equal(activeZone('upper_left', 6), 'upper_left');
        assert.equal(activeZone('upper_left_inner', 6), 'upper_left');
    });
    test('layout 16', () => {
        assert.equal(activeZone('upper_left_inner', 16), 'upper_left_inner');
        assert.equal(activeZone('upper_left', 16), null);
    });
    test('non zones', () => {
        for (const s of ['out_of_mouth', 'unknown', 'unavailable', null, undefined, 'x', 3]) {
            assert.equal(activeZone(s, 6), null);
            assert.equal(activeZone(s, 16), null);
        }
    });
});

describe('highPressureZones', () => {
    test('only positive', () => {
        const d = parseZoneData(attrs16({
            zone_high_pressure_seconds: { upper_right_inner: 1.5, upper_right_outer: 0 },
        }));
        assert.deepEqual([...highPressureZones(d)], ['upper_right_inner']);
    });
});

describe('isZoneGuideOn', () => {
    const st = { attributes: attrs16() };
    test('on', () => {
        assert.equal(isZoneGuideOn(undefined, st), true);
        assert.equal(isZoneGuideOn({ zone_guide: true, tooth_style: 'x' }, st), true);
    });
    test('gates', () => {
        assert.equal(isZoneGuideOn({ zone_guide: false }, st), false);
        assert.equal(isZoneGuideOn({ tooth_style: 'none' }, st), false);
        assert.equal(isZoneGuideOn({}, undefined), false);
        assert.equal(isZoneGuideOn({}, { attributes: attrs16({ zone_schema: 2 }) }), false);
    });
});

describe('missedZones', () => {
    test('6 zones: coverage, fallback, boundary and order', () => {
        const d = {
            layout: 6,
            seconds: { lower_left: 5, upper_left: 10 },
            coverage: { upper_right: 49, lower_right: 50, lower_front: 0 },
            targets: { lower_left: 20, upper_left: 20 },
            highPressure: {},
        };
        // upper_right 49 missed; lower_right exactly 50 kept; upper_left 50 kept;
        // lower_left 25 missed; upper_front no info skipped; lower_front 0 missed.
        assert.deepEqual(missedZones(d), ['upper_right', 'lower_left', 'lower_front']);
    });
    test('16 zones: canonical order and custom fraction', () => {
        const d = {
            layout: 16,
            seconds: { upper_right_inner: 1 },
            coverage: { lower_front_inner: 10, upper_right_outer: 20 },
            targets: { upper_right_inner: 10 },
            highPressure: {},
        };
        assert.deepEqual(missedZones(d), ['upper_right_outer', 'upper_right_inner', 'lower_front_inner']);
        assert.deepEqual(missedZones(d, 0.15), ['upper_right_inner', 'lower_front_inner']);
    });
    test('empty or invalid', () => {
        assert.deepEqual(missedZones(null), []);
        assert.deepEqual(missedZones(undefined), []);
        assert.deepEqual(missedZones({}), []);
        assert.deepEqual(missedZones({ layout: 6, seconds: {}, coverage: {}, targets: {} }), []);
    });
});

describe('isZoneComplete', () => {
    test('a string threshold from YAML is coerced', () => {
        const c = { layout: 6, seconds: {}, targets: {}, coverage: { upper_right: 80 } };
        assert.equal(isZoneComplete(c, '80'), true);
        assert.equal(isZoneComplete(c, '81'), false);
        assert.equal(isZoneComplete({ ...c, coverage: { upper_right: 90 } }, 'abc'), true);
        assert.equal(isZoneComplete(c, null), false);
        assert.equal(isZoneComplete(c, ''), false);
        assert.equal(isZoneComplete({ ...c, coverage: { upper_right: 90 } }, null), true);
    });
    const cov = (v) => ({ layout: 6, seconds: {}, targets: {}, coverage: { upper_right: v } });
    test('default threshold boundary', () => {
        assert.equal(isZoneComplete(cov(90)), true);
        assert.equal(isZoneComplete(cov(89)), false);
        // totalCoveragePct rounds to whole percent, so 89.9 counts as 90.
        assert.equal(isZoneComplete(cov(89.9)), true);
    });
    test('custom and clamped threshold', () => {
        assert.equal(isZoneComplete(cov(60), 60), true);
        assert.equal(isZoneComplete(cov(59), 60), false);
        assert.equal(isZoneComplete(cov(1), 0), true);
        assert.equal(isZoneComplete(cov(99), 500), false);
        assert.equal(isZoneComplete(cov(90), NaN), true);
        assert.equal(isZoneComplete(cov(89), 'x'), false);
    });
    test('invalid data', () => {
        assert.equal(isZoneComplete(null), false);
        assert.equal(isZoneComplete({ layout: 6, seconds: {}, coverage: {}, targets: {} }), false);
    });
});

describe('zoneLabelParts', () => {
    test('6-zone keys', () => {
        assert.deepEqual(zoneLabelParts('upper_left'), { base: 'upper_left', surface: null });
        assert.deepEqual(zoneLabelParts('lower_front'), { base: 'lower_front', surface: null });
    });
    test('16-zone keys', () => {
        assert.deepEqual(zoneLabelParts('lower_left_chewing'),
            { base: 'lower_left', surface: 'chewing' });
        assert.deepEqual(zoneLabelParts('upper_front_outer'),
            { base: 'upper_front', surface: 'outer' });
        assert.deepEqual(zoneLabelParts('lower_front_inner'),
            { base: 'lower_front', surface: 'inner' });
    });
    test('not a zone', () => {
        for (const v of ['out_of_mouth', 'unknown', 'unavailable', '', null, undefined, 5, 'upper_front_chewing', 'x']) {
            assert.equal(zoneLabelParts(v), null);
        }
    });
});
