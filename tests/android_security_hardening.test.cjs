const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..', 'android-app/www/app.js');
const COLLECTIONS = path.join(__dirname, '..', 'android-app/www/engine/collections_io.js');
const TRAFFIC = path.join(__dirname, '..', 'android-app/www/engine/traffic_service.js');

test('EV charger card renders station fields as text, never as markup', () => {
    const source = fs.readFileSync(APP, 'utf8');
    const start = source.indexOf('planned.forEach(st => {');
    assert.ok(start > -1, 'EV charger card renderer must exist');
    const block = source.slice(start, start + 1400);
    const template = block.slice(block.indexOf('card.innerHTML = `'), block.indexOf('`;', block.indexOf('card.innerHTML = `')));
    assert.ok(template.length > 0, 'EV charger card template must exist');
    assert.ok(!template.includes('${st.source}'), 'station source must not enter innerHTML');
    assert.ok(!template.includes('${'), 'no station-controlled interpolation in template');
    assert.ok(block.includes("querySelector('.ev-meta-detail').textContent"));
    assert.ok(block.includes('.textContent = String(st.source'), 'station source must be assigned via textContent');
});

test('import rejects oversized files before parsing', () => {
    const io = require(COLLECTIONS);
    const huge = 'name,lat,lon\n' + 'a,1,1\n'.repeat(1000000);
    assert.throws(() => io.previewPlacesImport(huge, 'big.csv'), /too large/);
});

test('import still accepts a normal file', () => {
    const io = require(COLLECTIONS);
    const out = io.previewPlacesImport('name,lat,lon\nHome,12.9716,77.5946\n', 'small.csv');
    assert.strictEqual(out.validPlaces.length, 1);
});

test('traffic deadline stays active through response parsing and rejects redirects', async () => {
    const ts = require(TRAFFIC);
    const originalFetch = global.fetch;
    const controller = new AbortController();
    try {
        global.fetch = async (url, options) => {
            assert.equal(options.redirect, 'error');
            assert.equal(options.credentials, 'omit');
            assert.equal(new URL(url).searchParams.get('bbox'), '1.00000,2.00000,3.00000,4.00000');
            return { ok: true, json: () => new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                controller.abort();
            }) };
        };
        const out = await ts.fetchRouteTrafficOverlay({ coords: [[1,2],[3,4]], config: { enabled: true, endpointUrl: 'https://example.com/flow' }, signal: controller.signal });
        assert.equal(out.available, false);
    } finally { global.fetch = originalFetch; }
});

test('traffic rejects malformed coordinates and bounds response size', async () => {
    const ts = require(TRAFFIC);
    const originalFetch = global.fetch;
    const args = { coords: [[1,2],[3,4]], config: { enabled: true, endpointUrl: 'https://example.com/flow' } };
    try {
        global.fetch = async () => ({ ok: true, json: async () => ({ segments: [{coords:[[1,2],[999,4]],speedKmh:10,freeFlowKmh:30},{geometry:{coordinates:[null,[2,3]]},speedKmh:10,freeFlowKmh:30}] }) });
        assert.equal((await ts.fetchRouteTrafficOverlay(args)).available, false);
        global.fetch = async () => ({ ok: true, headers: new Headers({'content-length':'3000000'}), json: async () => { throw new Error('must not read'); } });
        assert.equal((await ts.fetchRouteTrafficOverlay(args)).available, false);
        assert.equal((await ts.fetchRouteTrafficOverlay({...args,coords:[[null,2],[3,999]]})).available, false);
    } finally { global.fetch = originalFetch; }
});

test('traffic endpoint must be https', () => {
    const ts = require(TRAFFIC);
    const bad = ts.normalizeTrafficConfig({ enabled: true, endpointUrl: 'http://evil.example/flow' });
    assert.strictEqual(bad.endpointUrl, '');
});


test('import rejects blank, null and boolean coordinates and XML declarations', () => {
    const io = require(COLLECTIONS);
    assert.equal(io.previewPlacesImport('name,lat,lon\nA,,2', 'a.csv').validPlaces.length, 0);
    for (const value of [null, false, '']) {
        const data = JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [2,value] }, properties: { name: 'A' } });
        assert.equal(io.previewPlacesImport(data,'a.geojson').validPlaces.length,0);
    }
    assert.throws(() => io.previewPlacesImport('<!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]><gpx><wpt lat="1" lon="2"><name>&x;</name></wpt></gpx>', 'a.gpx'), /declarations/);
    assert.throws(() => io.previewPlacesImport('<wpt lat="1" lon="2"><name>A</name></wpt>', 'a.gpx'), /Invalid GPX/);
});

test('traffic refuses URL credentials and fragments', () => {
    const ts = require(TRAFFIC);
    for (const endpointUrl of ['https://user:pass@example.com/', 'https://example.com/#fragment', 'https://']) {
        assert.equal(ts.normalizeTrafficConfig({endpointUrl}).endpointUrl, '');
    }
});
