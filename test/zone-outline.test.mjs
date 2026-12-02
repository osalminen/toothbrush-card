// A marked band in the 16-zone drawing gets a closed outline: the teeth of its
// group clipped to the band's region, plus the band path (the split lines)
// clipped to the group's teeth.

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { ToothSVG } from '../src/toothbrush-svg.js';
import { markup } from './helpers/markup.mjs';

const GROUPS = { upper_right: 'ur', upper_front: 'uf', upper_left: 'ul', lower_left: 'll', lower_front: 'lf', lower_right: 'lr' };
const BANDS = Object.entries(GROUPS).flatMap(([zone, id]) => (zone.endsWith('_front')
    ? ['outer', 'inner'] : ['outer', 'chewing', 'inner']).map((s) => [`${zone}_${s}`, id, s]));

const render = (marked = [], n = 16) => {
    const classes = {};
    for (const key of marked) classes[key] = { 'zone-band': true, 'zone-mark': true };
    return markup(ToothSVG(classes, n, null));
};
const overlays = (text) => [...text.matchAll(/<g class="zone-band-outline-group"><g clip-path="url\(#([^)]+)\)">(.*?)<\/g><g clip-path="url\(#([^)]+)\)">(.*?)<\/g><\/g>/gs)]
    .map((m) => ({
        clip: m[1], teethD: (m[2].match(/ d="([^"]+)"/g) || []).map((x) => x.slice(4, -1)),
        splitClip: m[3], splitD: m[4].match(/ d="([^"]+)"/)[1], split: m[4],
    }));
const clipTeeth = (t, id) => (t.match(new RegExp(`<clipPath id="tb-zclip-${id}">(.*?)</clipPath>`, 's'))[1].match(/ d="([^"]+)"/g)).map((x) => x.slice(4, -1));
const closed = (d) => (/z\s*$/i.test(d) ? d : `${d} z`);

describe('band outline', () => {
    test('covers all 16 bands', () => assert.equal(BANDS.length, 16));

    for (const [key, id, surface] of BANDS) {
        test(`${key} marked gets its own clipped outline`, () => {
            const text = render([key]);
            const found = overlays(text);
            assert.equal(found.length, 1);
            assert.equal(found[0].clip, `tb-bclip-${id}-${surface}`);
            assert.deepEqual(found[0].teethD, clipTeeth(text, id).map(closed));
            assert.ok(found[0].teethD.every((d) => /z\s*$/i.test(d)));
            const bandD = text.match(new RegExp(`data-zone="${key}"[^>]* d="([^"]+)"`))[1];
            const clipD = text.match(new RegExp(`<clipPath id="tb-bclip-${id}-${surface}"><path clip-rule="evenodd" d="([^"]+)"`))[1];
            assert.equal(found[0].splitD, bandD);
            assert.equal(found[0].splitD, clipD);
            assert.equal(found[0].splitClip, `tb-zclip-${id}`);
            assert.match(found[0].split, /^<path class="zone-band-outline" d="[^"]+"\/>$/);
            assert.match(text, new RegExp(`<clipPath id="tb-bclip-${id}-${surface}"><path clip-rule="evenodd"`));
        });
    }

    test('the overlay strokes the teeth of the right group', () => {
        const upper = overlays(render(['upper_front_outer']))[0];
        const lower = overlays(render(['lower_front_outer']))[0];
        assert.notDeepEqual(upper.teethD, lower.teethD);
    });

    test('no overlay when no band is marked', () => {
        assert.equal(overlays(render()).length, 0);
        assert.ok(!render().includes('zone-band-outline'));
    });

    test('two adjacent marked bands each get one overlay', () => {
        const found = overlays(render(['upper_right_outer', 'upper_right_chewing']));
        assert.deepEqual(found.map((f) => f.clip).sort(), ['tb-bclip-ur-chewing', 'tb-bclip-ur-outer']);
    });

    test('all marked bands each get one overlay', () => {
        const found = overlays(render(BANDS.map(([k]) => k)));
        assert.equal(found.length, 16);
        assert.equal(new Set(found.map((f) => f.clip)).size, 16);
    });

    test('the 6-zone drawing has no band overlay', () => {
        const classes = { upper_right: { zone: true, 'zone-mark': true } };
        const text = markup(ToothSVG(classes, 6, null));
        assert.ok(!text.includes('zone-band-outline'));
        assert.ok(!text.includes('tb-bclip'));
    });
});
