// Flattens a ToothSVG template to plain markup for comparison. Class maps are
// written out as their class names, and the empty style attribute the zone
// guide's binding leaves behind is dropped, so only what a browser would see
// differently counts.

const isTemplate = (v) => v !== null && typeof v === 'object' && '_$litType$' in v;

export function flatSvg(result) {
    if (result === null || result === undefined || result === false
        || typeof result === 'symbol') return '';
    if (Array.isArray(result)) return result.map(flatSvg).join('');
    if (isTemplate(result)) {
        const { strings, values } = result;
        return strings.reduce(
            (out, part, i) => out + part + (i < values.length ? flatSvg(values[i]) : ''), '',
        ).replace(/ style=""/g, '').replace(/\r\n/g, '\n');
    }
    if (typeof result === 'object') {
        if (result.values && result.values[0] && typeof result.values[0] === 'object') {
            return Object.entries(result.values[0]).filter(([, on]) => on).map(([k]) => k).join(' ');
        }
        return '';
    }
    return String(result);
}

/** A sector map in the shape _getSectorData produces, with some zones set. */
export function sampleSectors() {
    const keys = ['upper_right', 'upper_front', 'upper_left', 'lower_left', 'lower_front', 'lower_right'];
    const out = {};
    keys.forEach((k, i) => { out[k] = { done: i < 2, brushing: i === 2 }; });
    return out;
}
