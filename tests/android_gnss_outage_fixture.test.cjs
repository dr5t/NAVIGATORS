const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./fixtures/gnss_outage_fixture.cjs');

const result = fixture.run();

test('fixture is explicitly labelled synthetic', () => {
    assert.strictEqual(result.synthetic, true);
    assert.match(result.note, /Not real-world accuracy/);
});

test('transitions between GNSS and dead reckoning are deterministic', () => {
    const at = (t) => result.samples.find(s => s.t === t);
    assert.strictEqual(at(9.9).gnssUsed, true);
    assert.strictEqual(at(9.9).mode, 'gnss_ins');
    assert.strictEqual(at(10).gnssUsed, false);
    assert.strictEqual(at(10).mode, 'dr');
    assert.strictEqual(at(39.9).mode, 'dr');
    assert.strictEqual(at(40).mode, 'reacq');
    assert.deepStrictEqual(result.modesSeen.sort(), ['dr', 'gnss_ins', 'reacq']);
});

test('position error stays bounded during the outage', () => {
    const during = result.samples.filter(s => s.t >= 10 && s.t < 40);
    assert.ok(during.length > 0);
    const maxErr = Math.max(...during.map(s => s.positionErrorM));
    assert.strictEqual(maxErr, result.maxPositionErrorDuringOutageM);
    assert.ok(maxErr < 10, `drift ${maxErr} m should stay bounded for a 30 s synthetic outage`);
});

test('velocity error stays bounded during the outage', () => {
    const during = result.samples.filter(s => s.t >= 10 && s.t < 40);
    assert.ok(Math.max(...during.map(s => s.velocityErrorMps)) < 1);
});

test('position converges after GNSS recovery', () => {
    assert.strictEqual(result.firstFixAfterOutageS, 40);
    assert.ok(result.recoveryWithinToleranceS !== null, 'must recover within tolerance');
    assert.ok(result.recoveryWithinToleranceS <= 5, 'recovery should be prompt');
    assert.ok(result.finalPositionErrorM < 2);
});

test('simulation is reproducible run to run', () => {
    const again = fixture.run();
    assert.deepStrictEqual(again.samples, result.samples);
});

test('a generated artefact is valid JSON with ground truth', () => {
    const out = path.join(__dirname, '..', 'results', 'gnss_outage_fixture.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    const parsed = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.strictEqual(parsed.synthetic, true);
    assert.ok(parsed.samples.every(s => Number.isFinite(s.truthX) && Number.isFinite(s.estX)));
    fs.unlinkSync(out);
});
