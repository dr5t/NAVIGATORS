/**
 * Synthetic GNSS outage fixture with exact ground truth.
 *
 * NOT real-world accuracy. The trajectory, IMU and GNSS are generated
 * analytically so drift is exactly measurable against known truth.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..', 'android-app/www/engine');
const context = { console, performance: { now: () => Date.now() } };
context.window = context;
context.globalThis = context;
vm.createContext(context);
for (const file of ['matrix.js', 'ekf.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
}
vm.runInContext('globalThis.EKF = ExtendedKalmanFilter;', context);
const EKF = context.EKF;

const DT = 0.1;
const SPEED = 10;
const OUTAGE_START = 10;
const OUTAGE_END = 40;
const TOTAL = 60;

function groundTruth(t) {
    return { x: SPEED * t, y: 0, vx: SPEED, vy: 0 };
}

function run() {
    const ekf = new EKF(DT);
    ekf.x[0][0] = 0;
    ekf.x[1][0] = 0;
    ekf.x[3][0] = SPEED;
    ekf.x[4][0] = 0;

    const samples = [];
    let firstFixAfterOutage = null;
    let recoveryStep = null;
    const RECOVERY_TOLERANCE = 5;

    for (let step = 0; step * DT <= TOTAL; step++) {
        const t = step * DT;
        const truth = groundTruth(t);
        const inOutage = t >= OUTAGE_START && t < OUTAGE_END;

        ekf.applyAdaptiveNoise(inOutage ? 'unusable' : 'trusted', inOutage);
        if (inOutage) ekf.setGnssDenied();
        ekf.predict([0, 0, 9.81], [0, 0, 0], null, false);

        if (!inOutage) {
            ekf.updateGnss([truth.x, truth.y], [truth.vx, truth.vy]);
            if (t >= OUTAGE_END && firstFixAfterOutage === null) firstFixAfterOutage = t;
        }

        const pos = ekf.getPosition();
        const vel = ekf.getVelocity();
        const err = Math.hypot(pos[0] - truth.x, pos[1] - truth.y);
        const vErr = Math.hypot(vel[0] - truth.vx, vel[1] - truth.vy);
        if (t >= OUTAGE_END && recoveryStep === null && err <= RECOVERY_TOLERANCE) recoveryStep = t;
        samples.push({
            t: Number(t.toFixed(2)),
            truthX: truth.x,
            estX: Number(pos[0].toFixed(4)),
            estY: Number(pos[1].toFixed(4)),
            positionErrorM: Number(err.toFixed(4)),
            velocityErrorMps: Number(vErr.toFixed(4)),
            mode: ekf.mode,
            gnssUsed: !inOutage
        });
    }

    const outageSamples = samples.filter(s => s.t >= OUTAGE_START && s.t < OUTAGE_END);
    const duringOutage = outageSamples.length ? Math.max(...outageSamples.map(s => s.positionErrorM)) : null;
    return {
        synthetic: true,
        note: 'Synthetic simulation with analytic ground truth. Not real-world accuracy.',
        parameters: { dt: DT, speedMps: SPEED, outageStartS: OUTAGE_START, outageEndS: OUTAGE_END, totalS: TOTAL },
        transitionToDrAtS: OUTAGE_START,
        transitionToGnssAtS: OUTAGE_END,
        maxPositionErrorDuringOutageM: duringOutage,
        maxVelocityErrorMps: Math.max(...samples.map(s => s.velocityErrorMps)),
        finalPositionErrorM: samples[samples.length - 1].positionErrorM,
        firstFixAfterOutageS: firstFixAfterOutage,
        recoveryWithinToleranceS: recoveryStep === null ? null : Number((recoveryStep - OUTAGE_END).toFixed(2)),
        modesSeen: [...new Set(samples.map(s => s.mode))],
        samples
    };
}

module.exports = { run, groundTruth, SPEED, DT, OUTAGE_START, OUTAGE_END };

if (require.main === module) {
    const out = process.argv[2];
    const result = run();
    const text = JSON.stringify(result, null, 2);
    if (out) fs.writeFileSync(out, text);
    console.log(JSON.stringify({ ...result, samples: undefined }, null, 2));
}
