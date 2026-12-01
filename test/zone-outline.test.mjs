// A marked front band in the 16-zone drawing gets a closed outline: the teeth
// of its group, stroked and clipped to the band's region.

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { ToothSVG } from '../src/toothbrush-svg.js';
import { markup } from './helpers/markup.mjs';

const FRONTS = [
    ['upper_front_outer', 'uf', 'outer'],
    ['upper_front_inner', 'uf', 'inner'],
    ['lower_front_outer', 'lf', 'outer'],
    ['lower_front_inner', 'lf', 'inner'],
];

const render = (marked = []) => {
    const classes = {};
    for (const key of marked) classes[key] = { 'zone-band': true, 'zone-mark': true };
    return markup(ToothSVG(classes, 16, null));
};
const overlays = (text) => [...text.matchAll(/<g class="zone-band-outline-group" clip-path="url\(#([^)]+)\)">(.*?)<\/g>/gs)]
    .map((m) => ({ clip: m[1], teeth: (m[2].match(/class="zone-band-outline"/g) || []).length }));

describe('front band outline', () => {
    for (const [key, id, surface] of FRONTS) {
        test(`${key} marked gets its own clipped outline`, () => {
            const text = render([key]);
            const found = overlays(text);
            assert.equal(found.length, 1);
            assert.equal(found[0].clip, `tb-bclip-${id}-${surface}`);
            assert.ok(found[0].teeth > 0);
            assert.match(text, new RegExp(`<clipPath id="tb-bclip-${id}-${surface}"><path clip-rule="evenodd"`));
        });
    }

    test('the overlay strokes the teeth of the right group', () => {
        const upper = render(['upper_front_outer']);
        const lower = render(['lower_front_outer']);
        const teeth = (t) => overlays(t)[0].teeth;
        const clipTeeth = (t, id) => (t.match(new RegExp(`<clipPath id="tb-zclip-${id}">(.*?)</clipPath>`, 's'))[1].match(/<path /g) || []).length;
        assert.ok(clipTeeth(upper, 'uf') > 0);
        assert.equal(teeth(upper), clipTeeth(upper, 'uf'));
        assert.equal(teeth(lower), clipTeeth(lower, 'lf'));
        const pathsOf = (t) => t.match(/<g class="zone-band-outline-group".*?<\/g>/s)[0].match(/ d="([^"]+)"/g);
        assert.notDeepEqual(pathsOf(upper), pathsOf(lower));
    });

    test('no overlay when no front band is marked', () => {
        assert.equal(overlays(render()).length, 0);
        assert.ok(!render().includes('zone-band-outline'));
    });

    test('a marked side band adds no overlay', () => {
        const text = render(['upper_right_outer', 'lower_left_chewing', 'upper_left_inner']);
        assert.equal(overlays(text).length, 0);
    });

    test('several marked front bands each get one overlay', () => {
        const found = overlays(render(FRONTS.map(([k]) => k)));
        assert.deepEqual(found.map((f) => f.clip).sort(),
            ['tb-bclip-lf-inner', 'tb-bclip-lf-outer', 'tb-bclip-uf-inner', 'tb-bclip-uf-outer']);
    });
});
