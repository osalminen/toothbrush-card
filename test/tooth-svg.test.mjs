// The tooth drawing without the zone guide must stay what it was on main.
// The fixture holds the flattened output of the pre-guide toothbrush-svg.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ToothSVG } from '../src/toothbrush-svg.js';
import { flatSvg, sampleSectors } from './helpers/svg-flat.mjs';

const expected = JSON.parse(
    readFileSync(new URL('./fixtures/tooth-svg-main.json', import.meta.url), 'utf8'));

// Whitespace between tags is not part of the drawing.
const squash = (markup) => markup.replace(/>\s+</g, '><').trim();

test('the 4-sector drawing is unchanged', () => {
    assert.equal(squash(flatSvg(ToothSVG(sampleSectors(), 4))), squash(expected.four));
});

test('the 6-sector drawing is unchanged', () => {
    assert.equal(squash(flatSvg(ToothSVG(sampleSectors(), 6))), squash(expected.six));
});
