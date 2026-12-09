const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'android-app/www/engine');
const context = { console, performance: { now: () => Date.now() } };
context.window = context;
context.globalThis = context;
vm.createContext(context);
for (const file of ['matrix.js', 'ekf.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
}
vm.runInContext('globalThis.EKF = ExtendedKalmanFilter;', context);
const EKF = context.EKF;

const identityState = (ekf) => {
    ekf.x[0][0] = 10;
    ekf.x[1][0] = 20;
    ekf.x[3][0] = 5;
    ekf.x[4][0] = 0;
};

test('defaults to nominal adaptation before any trust input', () => {
    const ekf = new EKF();
    assert.deepStrictEqual({ ...ekf.adaptive }, { pos: 1, vel: 1, qPos: 1, qVel: 1 });
});

test('maps GNSS trust levels to bounded measurement scales', () => {
    const ekf = new EKF();
    ekf.applyAdaptiveNoise('trusted');
    assert.strictEqual(ekf.adaptive.pos, 1);
    ekf.applyAdaptiveNoise('degraded');
    assert.strictEqual(ekf.adaptive.pos, 5);
    ekf.applyAdaptiveNoise('suspicious');
    assert.strictEqual(ekf.adaptive.pos, 50);
    ekf.applyAdaptiveNoise('unusable');
    assert.strictEqual(ekf.adaptive.pos, 1e4);
});

test('adaptation is clamped and rejects non-finite input', () => {
    const ekf = new EKF();
    ekf.applyAdaptiveNoise(null);
    assert.ok(ekf.adaptive.pos >= 1 && ekf.adaptive.pos <= 1e4);
    ekf.applyAdaptiveNoise(undefined, true);
    assert.ok(ekf.adaptive.qPos <= 4 && ekf.adaptive.qVel <= 2);
    ekf.adaptive.pos = NaN;
    const Q = ekf._buildProcessNoise();
    assert.ok(Number.isFinite(Q[0][0]));
});

test('DR mode raises process noise but stays bounded', () => {
    const ekf = new EKF();
    const nominal = ekf._buildProcessNoise()[0][0];
    ekf.applyAdaptiveNoise('unusable', true);
    const dr = ekf._buildProcessNoise()[0][0];
    assert.ok(dr > nominal);
    assert.ok(dr < nominal * 10);
});

test('low trust downweights the GNSS update instead of teleporting', () => {
    const fused = (trust) => {
        const ekf = new EKF();
        identityState(ekf);
        ekf.applyAdaptiveNoise(trust);
        for (let i = 0; i < 5; i++) ekf.updateGnss([60, 90], [5, 0]);
        return ekf.getPosition();
    };
    const trusted = fused('trusted');
    const unusable = fused('unusable');
    const truth = 60;
    assert.ok(Math.abs(trusted[0] - truth) < Math.abs(unusable[0] - truth));
    assert.ok(Number.isFinite(unusable[0]));
});

test('covariance stays symmetric and positive across adaptation changes', () => {
    const ekf = new EKF();
    identityState(ekf);
    for (const trust of ['trusted', 'degraded', 'suspicious', 'unusable']) {
        ekf.applyAdaptiveNoise(trust, trust === 'unusable');
        ekf.predict([0, 0, 9.81], [0, 0, 0.01], null, true);
        ekf.updateGnss([12, 22], [5, 0]);
        for (let i = 0; i < ekf.STATE_DIM; i++) {
            assert.ok(ekf.P[i][i] > 0, `variance ${i} must stay positive`);
            for (let j = 0; j < ekf.STATE_DIM; j++) {
                assert.ok(Math.abs(ekf.P[i][j] - ekf.P[j][i]) < 1e-6, 'P must stay symmetric');
                assert.ok(Number.isFinite(ekf.P[i][j]), 'P must stay finite');
            }
        }
    }
});
