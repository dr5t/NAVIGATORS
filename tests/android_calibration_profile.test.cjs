const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'android-app/www/engine/alignment.js'), 'utf8');
const context = { console: { log() {} } };
vm.createContext(context);
vm.runInContext(`${source}\nglobalThis.PhoneVehicleAligner = PhoneVehicleAligner;`, context);
const Aligner = context.PhoneVehicleAligner;

function memoryStorage() {
    const data = new Map();
    return {
        getItem: (k) => (data.has(k) ? data.get(k) : null),
        setItem: (k, v) => data.set(k, String(v)),
        removeItem: (k) => data.delete(k),
        size: () => data.size,
        raw: data
    };
}

function feedUntilLocked(aligner, speedTrace) {
    let t = 0;
    for (const speed of speedTrace) {
        t += 0.1;
        if (aligner.feed([0.5, 0, 9.81], speed, t)) return t;
    }
    return null;
}

function acceleratingTrace() {
    return Array.from({ length: 400 }, (_, i) => (i % 40 < 20 ? i % 20 * 0.5 : 9));
}

test('locks alignment with a bounded confidence score', () => {
    const aligner = new Aligner();
    const locked = feedUntilLocked(aligner, acceleratingTrace());
    assert.ok(locked !== null, 'aligner should lock');
    assert.ok(aligner.confidence > 0 && aligner.confidence <= 1);
});

test('saves and restores a high confidence profile', () => {
    const storage = memoryStorage();
    const aligner = new Aligner();
    feedUntilLocked(aligner, acceleratingTrace());
    aligner.confidence = 0.9;
    assert.strictEqual(aligner.saveProfile(storage), true);
    assert.strictEqual(storage.size(), 1);

    const restored = new Aligner();
    assert.strictEqual(restored.restoreProfile(storage), true);
    assert.strictEqual(restored.isAligned, true);
    assert.deepStrictEqual(restored.R, aligner.R);
});

test('never restores a low confidence profile', () => {
    const storage = memoryStorage();
    const aligner = new Aligner();
    feedUntilLocked(aligner, Array.from({ length: 400 }, () => 5));
    aligner.confidence = 0.2;
    assert.strictEqual(aligner.saveProfile(storage), false);
    assert.strictEqual(storage.size(), 0);
    assert.strictEqual(new Aligner().restoreProfile(storage), false);
});

test('rejects and evicts corrupt or non-orthonormal profiles', () => {
    const storage = memoryStorage();
    storage.setItem(Aligner.PROFILE_KEY, '{not json');
    assert.strictEqual(new Aligner().restoreProfile(storage), false);
    assert.strictEqual(storage.size(), 0);

    storage.setItem(Aligner.PROFILE_KEY, JSON.stringify({
        R: [[2, 0, 0], [0, 1, 0], [0, 0, 1]], confidence: 0.9, gravityMagnitude: 9.81, savedAt: Date.now()
    }));
    assert.strictEqual(new Aligner().restoreProfile(storage), false);
    assert.strictEqual(storage.size(), 0);
});

test('detects mounting change and invalidates the calibration', () => {
    const aligner = new Aligner();
    feedUntilLocked(aligner, acceleratingTrace());
    assert.strictEqual(aligner.isAligned, true);
    let t = 100;
    for (let i = 0; i < 400; i++) {
        t += 0.1;
        aligner.feed([7.0, 7.0, 3.0], 8, t);
    }
    assert.strictEqual(aligner.isAligned, false);
    assert.strictEqual(aligner.confidence, 0);
});

test('manual reset clears calibration and stored profile', () => {
    const storage = memoryStorage();
    const aligner = new Aligner();
    feedUntilLocked(aligner, Array.from({ length: 400 }, () => 5));
    aligner.confidence = 0.9;
    aligner.saveProfile(storage);
    aligner.clearProfile(storage);
    assert.strictEqual(aligner.isAligned, false);
    assert.strictEqual(storage.size(), 0);
    assert.strictEqual(aligner.restoreProfile(storage), false);
});

test('null storage is handled safely', () => {
    const aligner = new Aligner();
    assert.strictEqual(aligner.restoreProfile(null), false);
    assert.strictEqual(aligner.saveProfile(null), false);
    assert.doesNotThrow(() => aligner.clearProfile(null));
});
