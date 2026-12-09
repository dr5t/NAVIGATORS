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
    assert.ok(!template.includes('${st.availabilityStatus}'), 'availability must not enter innerHTML');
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

test('traffic fetch aborts a stalled endpoint instead of hanging', () => {
    const source = fs.readFileSync(TRAFFIC, 'utf8');
    assert.ok(source.includes('new AbortController()'), 'must create its own abort controller');
    assert.ok(source.includes('clearTimeout(timer)'), 'must clear the timeout on completion');
});

test('traffic endpoint must be https', () => {
    const ts = require(TRAFFIC);
    const bad = ts.normalizeTrafficConfig({ enabled: true, endpointUrl: 'http://evil.example/flow' });
    assert.strictEqual(bad.endpointUrl, '');
});
