const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(ROOT, 'android-app', 'www');

function createMockIndexedDb() {
    const stores = {
        tiles: new Map(),
        regions: new Map(),
        routes: new Map(),
        corridors: new Map()
    };

    function makeReq(executor) {
        const req = { onsuccess: null, onerror: null, result: undefined };
        queueMicrotask(() => {
            try {
                req.result = executor();
                if (req.onsuccess) req.onsuccess({ target: req });
            } catch (e) {
                req.error = e;
                if (req.onerror) req.onerror({ target: req });
            }
        });
        return req;
    }

    const dbObj = {
        objectStoreNames: { contains: (name) => Object.prototype.hasOwnProperty.call(stores, name) },
        createObjectStore: (name) => {
            stores[name] = new Map();
            return { createIndex: () => {} };
        },
        transaction: () => {
            const tx = {
                oncomplete: null,
                onerror: null,
                _pending: 0,
                _doneOne() {
                    this._pending--;
                    if (this._pending <= 0 && this.oncomplete) queueMicrotask(() => this.oncomplete());
                },
                objectStore: (name) => makeStoreApi(stores[name], tx)
            };
            function makeStoreApi(map, txObj) {
                return {
                    get: (key) => makeReq(() => map.get(key) || null),
                    put: (val) => makeReq(() => {
                        const key = val.key || val.id;
                        map.set(key, val);
                        queueMicrotask(() => { if (txObj.oncomplete) txObj.oncomplete(); });
                        return key;
                    }),
                    delete: (key) => makeReq(() => {
                        map.delete(key);
                        queueMicrotask(() => { if (txObj.oncomplete) txObj.oncomplete(); });
                        return true;
                    }),
                    clear: () => makeReq(() => {
                        map.clear();
                        queueMicrotask(() => { if (txObj.oncomplete) txObj.oncomplete(); });
                        return true;
                    }),
                    getAll: () => makeReq(() => Array.from(map.values())),
                    openCursor: () => {
                        const req = { onsuccess: null };
                        const entries = Array.from(map.entries());
                        let idx = 0;
                        txObj._pending++;
                        function next() {
                            if (!req.onsuccess) return;
                            if (idx >= entries.length) {
                                req.onsuccess({ target: { result: null } });
                                txObj._doneOne();
                                return;
                            }
                            const [k, v] = entries[idx++];
                            req.onsuccess({
                                target: {
                                    result: {
                                        value: v,
                                        delete: () => map.delete(k),
                                        continue: () => queueMicrotask(next)
                                    }
                                }
                            });
                        }
                        queueMicrotask(next);
                        return req;
                    },
                    index: () => ({
                        openCursor: () => {
                            const req = { onsuccess: null };
                            const sorted = Array.from(map.entries()).sort((a, b) => (a[1].lastAccess || 0) - (b[1].lastAccess || 0));
                            let idx = 0;
                            function next() {
                                if (!req.onsuccess) return;
                                if (idx >= sorted.length) {
                                    req.onsuccess({ target: { result: null } });
                                    return;
                                }
                                const [k, v] = sorted[idx++];
                                req.onsuccess({
                                    target: {
                                        result: {
                                            value: v,
                                            delete: () => map.delete(k),
                                            continue: () => queueMicrotask(next)
                                        }
                                    }
                                });
                            }
                            queueMicrotask(next);
                            return req;
                        }
                    })
                };
            }
            return tx;
        }
    };

    return {
        open: () => {
            const req = { onupgradeneeded: null, onsuccess: null, onerror: null, result: dbObj };
            queueMicrotask(() => {
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

function loadAppRuntime({ hasAccelerometer = true, hasGyroscope = true, fetchImpl = null } = {}) {
    let nowMs = 10000;
    const listeners = {};
    const storage = new Map();
    const emittedUpdates = [];

    const mockNative = {
        async checkLocationPermission() {
            return { status: 'precise', fineGranted: true, coarseGranted: true, gpsEnabled: true, networkEnabled: true };
        },
        async requestLocationPermission() {
            return this.checkLocationPermission();
        },
        async getCapabilities() {
            return {
                hasAccelerometer,
                hasGyroscope,
                hasRotationVector: hasAccelerometer && hasGyroscope,
                online: true,
                permission: await this.checkLocationPermission(),
                storage: { freeBytes: 5_000_000_000, totalBytes: 64_000_000_000, appDataBytes: 4_000_000 }
            };
        },
        async getStorageStats() {
            return { freeBytes: 5_000_000_000, totalBytes: 64_000_000_000, appDataBytes: 4_000_000 };
        },
        async startSensors() { return { started: true }; },
        async stopSensors() { return { started: false }; },
        addListener(name, cb) {
            listeners[name] = cb;
            return { remove: () => { delete listeners[name]; } };
        }
    };

    const windowObj = {
        Capacitor: { Plugins: { XMapsNative: mockNative } },
        navigator: { onLine: true }
    };

    const sandbox = {
        window: windowObj,
        self: windowObj,
        globalThis: windowObj,
        document: { baseURI: 'https://localhost/' },
        navigator: windowObj.navigator,
        indexedDB: createMockIndexedDb(),
        localStorage: {
            getItem: (k) => (storage.has(k) ? storage.get(k) : null),
            setItem: (k, v) => storage.set(k, String(v)),
            removeItem: (k) => storage.delete(k)
        },
        performance: { now: () => nowMs },
        Blob: class MockBlob {
            constructor(parts = []) {
                const str = parts.map(p => (typeof p === 'string' ? p : String(p))).join('');
                this.size = Buffer.byteLength(str);
                this._data = str;
            }
        },
        URL,
        URLSearchParams,
        AbortController,
        fetch: fetchImpl || (async () => ({ ok: false, status: 503 })),
        setInterval: () => 1,
        clearInterval: () => {},
        setTimeout,
        clearTimeout,
        console,
        Math,
        Float32Array,
        Array,
        Object,
        Promise,
        Number,
        String,
        Boolean,
        Error,
        JSON,
        Date
    };
    windowObj.localStorage = sandbox.localStorage;
    windowObj.indexedDB = sandbox.indexedDB;
    sandbox.window = windowObj;

    const ctx = vm.createContext(sandbox);
    const scripts = [
        'engine/matrix.js',
        'engine/preprocessing.js',
        'engine/ekf.js',
        'engine/alignment.js',
        'engine/map_matcher.js',
        'engine/pedestrian.js',
        'engine/router.js',
        'engine/route_progress.js',
        'device_profiler.js',
        'local_map.js',
        'map_store.js',
        'nav_engine.js'
    ];
    for (const rel of scripts) {
        const code = fs.readFileSync(path.join(WWW, rel), 'utf8');
        vm.runInContext(code, ctx, { filename: rel });
    }

    return {
        ctx,
        windowObj,
        listeners,
        emittedUpdates,
        advanceTime(ms) { nowMs += ms; },
        getNow() { return nowMs; }
    };
}

function makeSampleLocalMap(ctx) {
    return new ctx.window.LocalMap({
        origin: { lat: 12.9716, lon: 77.5946 },
        bounds: [12.9616, 77.5846, 12.9816, 77.6046],
        downloaded_at: '2026-12-08T00:00:00Z',
        roads: [
            { id: 'r1', name: 'MG Road', points: [[0, 0], [100, 0], [200, 0], [300, 0]] },
            { id: 'r2', name: 'Brigade Road', points: [[200, 0], [200, 120], [200, 240]] },
            { id: 'r3', name: 'Residency Road', points: [[0, 120], [100, 120], [200, 120]] }
        ],
        pois: [
            { id: 'p1', name: 'Metro Fuel Station', category: 'fuel', lat: 12.9716, lon: 77.5964, source: 'osm' }
        ]
    });
}

test('model contract and normalization files match Android WebView requirements', () => {
    execFileSync(process.execPath, [path.join(ROOT, 'android-app', 'scripts', 'sync-model.mjs')]);
    const simDir = path.join(ROOT, 'simulator');
    for (const file of ['model.onnx', 'model.onnx.data', 'model.contract.json', 'norm_stats.json']) {
        const srcHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(simDir, file))).digest('hex');
        const dstHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(WWW, file))).digest('hex');
        assert.equal(dstHash, srcHash, `Synced ${file} checksum must match canonical simulator/ artifact`);
    }
    const contract = JSON.parse(fs.readFileSync(path.join(WWW, 'model.contract.json'), 'utf8'));
    const norm = JSON.parse(fs.readFileSync(path.join(WWW, 'norm_stats.json'), 'utf8'));
    assert.equal(contract.window_size, 200);
    assert.equal(contract.sample_rate_hz, 10);
    assert.equal(contract.external_data, true);
    assert.deepEqual(contract.output_order, ['north', 'east']);
    assert.equal(contract.mean.length, 6);
    assert.equal(contract.std.length, 6);
    assert.deepEqual(contract.mean, norm.mean);
    assert.deepEqual(contract.std, norm.std);
    assert.equal(fs.existsSync(path.join(WWW, 'model.onnx')), true);
    assert.equal(fs.existsSync(path.join(WWW, 'model.onnx.data')), true);
});

test('all 4 GNSS x Internet state transitions and EKF dead reckoning', async () => {
    const rt = loadAppRuntime({ hasAccelerometer: true, hasGyroscope: true });
    const updates = [];
    const engine = new rt.ctx.window.XMapsNavEngine({ update: (u) => updates.push(u) });
    const localMap = makeSampleLocalMap(rt.ctx);
    engine.setLocalMap(localMap);

    let capturedShape = null;
    engine.modelContract = JSON.parse(fs.readFileSync(path.join(WWW, 'model.contract.json'), 'utf8'));
    engine.session = {
        inputNames: ['imu_input'],
        outputNames: ['velocity'],
        async run(feeds) {
            capturedShape = feeds.imu_input.dims;
            return { velocity: { data: new Float32Array([0.0, 9.5]) } };
        }
    };
    rt.ctx.ort = {
        Tensor: class MockTensor {
            constructor(type, data, dims) {
                this.type = type;
                this.data = data;
                this.dims = dims;
            }
        }
    };

    await engine.start('vehicle', 0.7);

    rt.listeners.gnssFix({
        lat: 12.9716,
        lon: 77.5946,
        accuracy: 5.0,
        speed: 9.0,
        speedKnown: true,
        bearing: 1.5708,
        bearingKnown: true,
        timestamp: rt.getNow()
    });

    for (let i = 0; i < 205; i++) {
        rt.advanceTime(100);
        rt.listeners.imuSample({
            ax: 0.9 * Math.sin(i * 0.4),
            ay: 0.25 * Math.cos(i * 0.3),
            az: 9.81 + 0.6 * Math.sin(i * 0.5),
            gx: 0.02,
            gy: 0.01,
            gz: 0.12,
            hasAccel: true,
            hasGyro: true,
            headingRad: 1.5708,
            timestamp: rt.getNow()
        });
        if (i < 15) {
            rt.listeners.gnssFix({
                lat: 12.9716,
                lon: 77.5946 + (i * 0.00001),
                accuracy: 5.0,
                speed: 9.0,
                speedKnown: true,
                bearing: 1.5708,
                bearingKnown: true,
                timestamp: rt.getNow()
            });
        }
        await engine.processVehicleStep();
    }

    assert.deepEqual([...capturedShape], [1, 200, 6]);
    const latestNormal = updates.find(u => u.gnss_state === 'NORMAL');
    assert.ok(latestNormal, 'Should enter NORMAL with valid GNSS fix');

    engine.setGnssOutage(true);
    for (let i = 0; i < 15; i++) {
        rt.advanceTime(100);
        rt.listeners.imuSample({
            ax: 1.1 * Math.sin(i * 0.5),
            ay: 0.3 * Math.cos(i * 0.4),
            az: 9.81 + 0.7 * Math.sin(i * 0.6),
            gx: 0.03,
            gy: 0.02,
            gz: 0.15,
            hasAccel: true,
            hasGyro: true,
            timestamp: rt.getNow()
        });
        await engine.processVehicleStep();
    }

    const drUpdate = updates[updates.length - 1];
    assert.equal(drUpdate.gnss_state, 'DEAD_RECKONING');
    assert.equal(drUpdate.gnss_available, false);
    assert.equal(drUpdate.ai_active, true);
    assert.ok(Number.isFinite(drUpdate.estimated_lat));
    assert.ok(Number.isFinite(drUpdate.estimated_lon));

    engine.setGnssOutage(false);
    rt.advanceTime(100);
    rt.listeners.gnssFix({
        lat: drUpdate.estimated_lat,
        lon: drUpdate.estimated_lon,
        accuracy: 12.0,
        speed: 9.0,
        speedKnown: true,
        bearing: 1.5708,
        bearingKnown: true,
        timestamp: rt.getNow()
    });
    await engine.processVehicleStep();
    assert.equal(updates[updates.length - 1].gnss_state, 'REACQUIRING');

    for (let i = 0; i < 34; i++) {
        rt.advanceTime(100);
        rt.listeners.imuSample({
            ax: 0.4, ay: 0.02, az: 9.81, gx: 0.001, gy: 0.001, gz: 0.01,
            hasAccel: true, hasGyro: true, timestamp: rt.getNow()
        });
        rt.listeners.gnssFix({
            lat: drUpdate.estimated_lat,
            lon: drUpdate.estimated_lon,
            accuracy: 8.0,
            speed: 9.0,
            speedKnown: true,
            bearing: 1.5708,
            bearingKnown: true,
            timestamp: rt.getNow()
        });
        await engine.processVehicleStep();
    }
    assert.equal(updates[updates.length - 1].gnss_state, 'NORMAL');
    await engine.stop();
});

test('missing IMU sensors degrades gracefully without crashing or fabricating data', async () => {
    const rt = loadAppRuntime({ hasAccelerometer: false, hasGyroscope: false });
    const updates = [];
    const engine = new rt.ctx.window.XMapsNavEngine({ update: (u) => updates.push(u) });

    await engine.start('vehicle', 0.7);
    rt.listeners.gnssFix({
        lat: 12.9716,
        lon: 77.5946,
        accuracy: 6.0,
        speed: 5.0,
        speedKnown: true,
        bearing: 0,
        bearingKnown: true,
        timestamp: rt.getNow()
    });
    await engine.processVehicleStep();
    const onlineOnly = updates[updates.length - 1];
    assert.equal(onlineOnly.nav_mode, 'gnss_only');
    assert.equal(onlineOnly.has_imu, false);

    engine.setGnssOutage(true);
    for (let i = 0; i < 15; i++) {
        rt.advanceTime(100);
        await engine.processVehicleStep();
    }
    const lost = updates[updates.length - 1];
    assert.equal(lost.status, 'limited');
    assert.equal(lost.gnss_available, false);
    assert.equal(lost.has_imu, false);
    await engine.stop();
});

test('ZUPT stationary detector zeros residual velocity', () => {
    const rt = loadAppRuntime();
    const detector = new rt.ctx.window.VehicleMotionDetector();
    for (let i = 0; i < 20; i++) {
        detector.update([0.005, -0.004, 9.81], [0.001, -0.001, 0.002], 0.0, 0.1);
    }
    assert.equal(detector.isStationary, true);
    assert.equal(detector.motionState, 'STATIONARY');
});

test('walking mode counts steps and computes DR offset on GNSS loss', async () => {
    const rt = loadAppRuntime({ hasAccelerometer: true, hasGyroscope: true });
    const updates = [];
    const engine = new rt.ctx.window.XMapsNavEngine({ update: (u) => updates.push(u) });
    await engine.start('walking', 0.75);

    rt.listeners.gnssFix({
        lat: 12.9716, lon: 77.5946, accuracy: 5.0, speed: 1.2, speedKnown: true, bearing: 0, bearingKnown: true, timestamp: rt.getNow()
    });
    await engine.processWalkingStep();

    engine.setGnssOutage(true);
    for (let i = 0; i < 12; i++) {
        rt.advanceTime(300);
        const peak = i % 2 === 0 ? 12.8 : 8.5;
        rt.listeners.imuSample({
            ax: 0, ay: 0, az: peak, gx: 0, gy: 0, gz: 0,
            hasAccel: true, hasGyro: true, headingRad: 0.5, timestamp: rt.getNow()
        });
        await engine.processWalkingStep();
    }
    const last = updates[updates.length - 1];
    assert.equal(last.walking, true);
    assert.ok(last.steps >= 1);
    assert.equal(last.gnss_available, false);
    await engine.stop();
});

test('map store enforces 50MB eviction policy and persists active route and saved places', async () => {
    const rt = loadAppRuntime();
    const store = new rt.ctx.window.XMapsMapStore(100);

    await store.putTile('std:1:1:1', new rt.ctx.Blob(['a'.repeat(60)]));
    await new Promise(r => setTimeout(r, 15));
    await store.putTile('std:1:1:2', new rt.ctx.Blob(['b'.repeat(60)]));
    const usage = await store.getCacheUsage();
    assert.ok(usage.tileBytes <= 100);
    assert.equal(await store.getTile('std:1:1:1'), null);
    assert.ok(await store.getTile('std:1:1:2'));

    await store.saveActiveRoute({
        origin: { lat: 12.9716, lon: 77.5946 },
        destination: { lat: 12.9736, lon: 77.5966 },
        mode: 'driving',
        route: { distance_m: 320, duration_s: 45, coordinates: [[12.9716, 77.5946], [12.9736, 77.5966]], steps: [] }
    });
    const active = await store.getActiveRoute();
    assert.equal(active.mode, 'driving');
    assert.equal(active.route.distance_m, 320);

    const savedState = store.toggleSavedPlace({ name: 'City Center', lat: 12.9716, lon: 77.5946 });
    assert.equal(savedState, true);
    assert.equal(store.isPlaceSaved(12.9716, 77.5946), true);
    store.addRecentSearch({ name: 'Metro Fuel Station', lat: 12.9716, lon: 77.5964 });
    assert.equal(store.getRecentSearches().length, 1);
});

test('router handles OSRM driving/walking profiles with alternatives and offline A* fallback', async () => {
    const seenUrls = [];
    const rt = loadAppRuntime({
        fetchImpl: async (url) => {
            seenUrls.push(url);
            return {
                ok: true,
                async json() {
                    return {
                        code: 'Ok',
                        routes: [
                            {
                                distance: 1200,
                                duration: 180,
                                geometry: { coordinates: [[77.5946, 12.9716], [77.5966, 12.9736]] },
                                legs: [{ steps: [{ distance: 1200, duration: 180, name: 'MG Road', maneuver: { type: 'depart', location: [77.5946, 12.9716] } }] }]
                            },
                            {
                                distance: 1450,
                                duration: 220,
                                geometry: { coordinates: [[77.5946, 12.9716], [77.5955, 12.9736], [77.5966, 12.9736]] },
                                legs: [{ steps: [{ distance: 1450, duration: 220, name: 'Alt Road', maneuver: { type: 'depart', location: [77.5946, 12.9716] } }] }]
                            }
                        ]
                    };
                }
            };
        }
    });

    const router = new rt.ctx.window.NavigatorsRouter();
    const walkRes = await router.route(12.9716, 77.5946, 12.9736, 77.5966, null, { mode: 'walking', isOnline: true });
    assert.equal(walkRes.source, 'osrm_online');
    assert.equal(walkRes.routes.length, 2);
    assert.ok(seenUrls[0].includes('/route/v1/foot/'));
    assert.ok(seenUrls[0].includes('alternatives=true'));

    const localMap = makeSampleLocalMap(rt.ctx);
    const [destLat, destLon] = localMap.toLatLon([200, 220]);
    const offlineDrive = await router.route(12.9716, 77.5946, destLat, destLon, localMap, { mode: 'driving', forceOffline: true, isOnline: false });
    const offlineWalk = await router.route(12.9716, 77.5946, destLat, destLon, localMap, { mode: 'walking', forceOffline: true, isOnline: false });
    assert.equal(offlineDrive.source, 'local_astar');
    assert.ok(offlineWalk.duration_s > offlineDrive.duration_s);
});

test('RouteProgress tracks named properties, scaled duration, DR safety, and VoiceCoach off-route alerts', () => {
    const rt = loadAppRuntime();
    const { RouteProgress, VoiceCoach } = rt.ctx.window;

    const coords = [[12.9716, 77.5946], [12.9761, 77.5946], [12.9806, 77.5946]];
    const route = {
        source: 'osrm_online',
        mode: 'driving',
        distance_m: 1000,
        duration_s: 120,
        coordinates: coords,
        steps: [
            { instruction: 'Head north', type: 'depart', distance_m: 500, duration_s: 60, location: coords[0] },
            { instruction: 'Continue straight', type: 'continue', distance_m: 500, duration_s: 60, location: coords[1] },
            { instruction: 'Arrive at destination', type: 'arrive', distance_m: 0, duration_s: 0, location: coords[2] }
        ]
    };

    const index = RouteProgress.index(route);
    assert.equal(RouteProgress.validAppearance([1, 2, 3, 4, 5, 6, 0, 0], coords.length), false);

    const first = RouteProgress.advance(index, null, {
        lat: 12.9716, lon: 77.5946, heading: 0, speed: 10, positionError: 5
    }, { canAdvance: true, teleported: true });
    assert.ok(RouteProgress.validAppearance(first.appearance, coords.length));
    assert.ok(first.appearance.along <= 5);

    const mid = RouteProgress.advance(index, first.appearance, {
        lat: 12.9761, lon: 77.5946, heading: 0, speed: 10, positionError: 18
    }, { canAdvance: true, drMode: true, teleported: false });
    assert.equal(mid.appearance.along, first.appearance.along);

    const drStep = RouteProgress.advance(index, first.appearance, {
        lat: 12.9718, lon: 77.5946, heading: 0, speed: 10, positionError: 18
    }, { canAdvance: true, drMode: true, teleported: false });
    assert.ok(drStep.appearance.along > 15 && drStep.appearance.along < 40);

    const halfwaySummary = RouteProgress.summary(index, {
        lat: coords[1][0], lon: coords[1][1], snapped: coords[1], along: index.total / 2, offset: 0, seg: 1, offRoute: false
    }, 'driving');
    assert.ok(halfwaySummary.remainingDuration >= 55 && halfwaySummary.remainingDuration <= 65);
    assert.notEqual(Math.round(halfwaySummary.remainingDuration), Math.round(halfwaySummary.remaining));

    assert.equal(RouteProgress.advance(index, drStep.appearance, null, { canAdvance: false }).appearance, drStep.appearance);

    const coach = new VoiceCoach();
    const offMsg = coach.select({ off: { key: 'off:1', phrase: 'You have left the route' } }, 1000);
    assert.equal(offMsg, 'You have left the route');
    const finalMsg = coach.select({ final: { key: 'final:1', phrase: 'Turn left now' } }, 2700);
    assert.equal(finalMsg, 'Turn left now');
});

test('offline router enforces one-way, access, and vehicle-mode restrictions and hashes geometry without collisions', async () => {
    const rt = loadAppRuntime();
    const { NavigatorsRouter, LocalMap } = rt.ctx.window;
    const router = new NavigatorsRouter();

    const hDrive = NavigatorsRouter.hashRoute([[12.9716, 77.5946], [12.9726, 77.5946]], 'local_astar', 'driving');
    const hWalk = NavigatorsRouter.hashRoute([[12.9716, 77.5946], [12.9726, 77.5946]], 'local_astar', 'walking');
    const hDiffMid = NavigatorsRouter.hashRoute([[12.9716, 77.5946], [12.9720, 77.5950], [12.9726, 77.5946]], 'local_astar', 'driving');
    assert.notEqual(hDrive, hWalk);
    assert.notEqual(hDrive, hDiffMid);

    const restrictedMap = new LocalMap({
        origin: { lat: 12.9716, lon: 77.5946 },
        bounds: [12.9616, 77.5846, 12.9816, 77.6046],
        downloaded_at: '2026-12-09T00:00:00Z',
        roads: [
            { id: 'f1', name: 'Foot Path', highway: 'footway', points: [[0, 0], [0, 150]] },
            { id: 'o1', name: 'One Way West', one_way: -1, points: [[0, 0], [150, 0]] },
            { id: 'p1', name: 'Private Drive', access: 'private', points: [[0, 150], [150, 150]] },
            { id: 'm1', name: 'Expressway', highway: 'motorway', points: [[150, 0], [150, 150]] }
        ],
        pois: []
    });

    const [nLat, nLon] = restrictedMap.toLatLon([150, 150]);
    const driveBlocked = await router.route(12.9716, 77.5946, nLat, nLon, restrictedMap, { mode: 'driving', forceOffline: true, isOnline: false });
    assert.equal(driveBlocked.success, false);

    const [fLat, fLon] = restrictedMap.toLatLon([0, 150]);
    const walkFootway = await router.route(12.9716, 77.5946, fLat, fLon, restrictedMap, { mode: 'walking', forceOffline: true, isOnline: false });
    assert.equal(walkFootway.success, true);

    const [oLat, oLon] = restrictedMap.toLatLon([150, 0]);
    const driveAgainstOneWay = await router.route(12.9716, 77.5946, oLat, oLon, restrictedMap, { mode: 'driving', forceOffline: true, isOnline: false });
    assert.equal(driveAgainstOneWay.success, false);
    const driveWithOneWay = await router.route(oLat, oLon, 12.9716, 77.5946, restrictedMap, { mode: 'driving', forceOffline: true, isOnline: false });
    assert.equal(driveWithOneWay.success, true);
});

test('map store bounds corridor storage and preserves regions while releasing navigation resources', async () => {
    const rt = loadAppRuntime();
    const store = new rt.ctx.window.XMapsMapStore(100);
    store.corridorLimitBytes = 250;

    await store._tx('regions', 'readwrite', s => s.put({ id: 'keep_reg', name: 'Bengaluru', sizeBytes: 500, origin: { lat: 12.97, lon: 77.59 }, downloadedAt: '2026-12-09T00:00:00Z' }));
    const ok1 = await store.putCorridor('c1', { roads: [{ id: '1', name: 'A'.repeat(120) }] });
    assert.equal(ok1, true);
    await new Promise(r => setTimeout(r, 15));
    const ok2 = await store.putCorridor('c2', { roads: [{ id: '2', name: 'B'.repeat(120) }] });
    assert.equal(ok2, true);
    assert.equal(await store._tx('corridors', 'readonly', s => s.get('c1')), null);
    assert.ok(await store._tx('corridors', 'readonly', s => s.get('c2')));

    const tooLarge = await store.putCorridor('c3', { roads: [{ id: '3', name: 'C'.repeat(400) }] });
    assert.equal(tooLarge, false);

    await store.releaseCorridors('c2');
    assert.ok(await store._tx('corridors', 'readonly', s => s.get('c2')));
    await store.releaseCorridors();
    assert.equal(await store._tx('corridors', 'readonly', s => s.get('c2')), null);
    assert.equal((await store.listRegions()).length, 1);
});

test('app.js prevents forceOffline reroutes, async race overwrites, premature stop arrival, and preserves restored alternative and arrival speech', async () => {
    const elements = {};
    const makeEl = (id) => {
        const classes = new Set();
        const handlers = {};
        const children = [];
        let htmlVal = '';
        return {
            id,
            textContent: '',
            get innerHTML() { return htmlVal; },
            set innerHTML(v) { htmlVal = String(v); if (v === '') children.length = 0; },
            value: '',
            checked: true,
            disabled: false,
            dataset: {},
            style: {},
            children,
            classList: {
                add: (...c) => c.forEach(x => classes.add(x)),
                remove: (...c) => c.forEach(x => classes.delete(x)),
                toggle: (x, force) => {
                    if (force === undefined) {
                        if (classes.has(x)) classes.delete(x);
                        else classes.add(x);
                    } else if (force) classes.add(x);
                    else classes.delete(x);
                },
                contains: (x) => classes.has(x)
            },
            addEventListener: (ev, fn) => {
                handlers[ev] = handlers[ev] || [];
                handlers[ev].push(fn);
            },
            setPointerCapture: () => {},
            focus: () => {},
            querySelectorAll: () => [],
            querySelector: () => makeEl(`${id}_child`),
            appendChild: (ch) => { children.push(ch); },
            _trigger: (ev, payload = {}) => {
                for (const fn of handlers[ev] || []) fn({ target: elements[id], ...payload });
            }
        };
    };

    const getEl = (id) => (elements[id] || (elements[id] = makeEl(id)));
    const fetchLog = [];
    let deferResolve = null;
    let routeCallNum = 0;

    function mountApp({ sharedIdb, online = true } = {}) {
        const ttsCalls = [];
        let ttsStopCount = 0;
        const listeners = {};
        const storage = new Map();
        const intervalFns = [];
        let nowMs = 10000;

        const mockNative = {
            async checkLocationPermission() { return { status: 'precise', fineGranted: true, coarseGranted: true }; },
            async requestLocationPermission() { return this.checkLocationPermission(); },
            async getCapabilities() {
                return { hasAccelerometer: true, hasGyroscope: true, hasRotationVector: true, online, permission: { status: 'precise' }, storage: { freeBytes: 1e9 } };
            },
            async getStorageStats() { return { freeBytes: 1e9 }; },
            async startSensors() { return { started: true }; },
            async stopSensors() { return { started: false }; },
            addListener(name, cb) { listeners[name] = cb; return { remove: () => {} }; }
        };
        const mockTts = {
            async speak({ text }) { ttsCalls.push(text); },
            async stop() { ttsStopCount++; },
            async getVoices() { return { voices: [{ id: 'en-local', networkRequired: false }] }; },
            async setVoice() {}
        };

        const bodyEl = makeEl('body');
        const win = {
            Capacitor: { Plugins: { XMapsNative: mockNative, XMapsTts: mockTts } },
            navigator: { onLine: online },
            addEventListener: () => {}
        };
        const doc = {
            baseURI: 'https://localhost/',
            readyState: 'complete',
            hidden: false,
            body: bodyEl,
            getElementById: getEl,
            querySelectorAll: (sel) => {
                if (sel === '.mode-tab') return [getEl('mode-drive-btn'), getEl('mode-walk-btn')];
                return [];
            },
            createElement: (tag) => makeEl(`${tag}_${Math.random()}`),
            addEventListener: () => {}
        };
        getEl('mode-drive-btn').dataset.mode = 'driving';
        getEl('mode-walk-btn').dataset.mode = 'walking';

        const leafletStub = {
            map: () => ({
                on: () => {},
                setView: () => {},
                panTo: () => {},
                fitBounds: () => {},
                getZoom: () => 16,
                getCenter: () => ({ lat: 12.9716, lng: 77.5946 }),
                hasLayer: () => false,
                addLayer: () => {},
                removeLayer: () => {}
            }),
            TileLayer: { extend: (proto) => function T() { Object.assign(this, proto); return { addTo: () => this }; } },
            polyline: () => ({ addTo() { return this; }, bringToFront() {} }),
            marker: () => ({ addTo() { return this; }, setLatLng() {}, setIcon() {} }),
            divIcon: () => ({}),
            canvas: () => ({}),
            featureGroup: () => ({ addTo() { return this; }, bringToBack() {}, bringToFront() {} }),
            latLngBounds: (c) => c
        };

        const sb = {
            window: win,
            self: win,
            globalThis: win,
            document: doc,
            navigator: win.navigator,
            L: leafletStub,
            indexedDB: sharedIdb,
            localStorage: {
                getItem: (k) => (storage.has(k) ? storage.get(k) : null),
                setItem: (k, v) => storage.set(k, String(v)),
                removeItem: (k) => storage.delete(k)
            },
            performance: { now: () => nowMs },
            Blob: class B { constructor(p = []) { this.size = Buffer.byteLength(p.join('')); } },
            URL,
            URLSearchParams,
            AbortController,
            fetch: async (url) => {
                fetchLog.push(url);
                routeCallNum++;
                if (url.includes('router.project-osrm.org')) {
                    if (routeCallNum === 2) {
                        return new Promise((resolve) => {
                            deferResolve = () => resolve({
                                ok: true,
                                async json() {
                                    return {
                                        code: 'Ok',
                                        routes: [{
                                            distance: 900,
                                            duration: 90,
                                            geometry: { coordinates: [[77.5946, 12.9716], [77.5946, 12.9756], [77.5946, 12.9797]] },
                                            legs: [{ steps: [{ distance: 900, duration: 90, name: 'Stale Ave', maneuver: { type: 'depart', location: [77.5946, 12.9716] } }] }]
                                        }]
                                    };
                                }
                            });
                        });
                    }
                    return {
                        ok: true,
                        async json() {
                            return {
                                code: 'Ok',
                                routes: [
                                    {
                                        distance: 900,
                                        duration: 90,
                                        geometry: { coordinates: [[77.5946, 12.9716], [77.5946, 12.9756], [77.5946, 12.9797]] },
                                        legs: [{ steps: [
                                            { distance: 450, duration: 45, name: 'Primary Rd', maneuver: { type: 'depart', location: [77.5946, 12.9716] } },
                                            { distance: 450, duration: 45, name: 'Primary Rd', maneuver: { type: 'continue', location: [77.5946, 12.9756] } },
                                            { distance: 0, duration: 0, name: 'Primary Rd', maneuver: { type: 'arrive', location: [77.5946, 12.9797] } }
                                        ] }]
                                    },
                                    {
                                        distance: 1100,
                                        duration: 110,
                                        geometry: { coordinates: [[77.5946, 12.9716], [77.5960, 12.9756], [77.5946, 12.9797]] },
                                        legs: [{ steps: [
                                            { distance: 550, duration: 55, name: 'Alt Rd', maneuver: { type: 'depart', location: [77.5946, 12.9716] } },
                                            { distance: 550, duration: 55, name: 'Alt Rd', maneuver: { type: 'continue', location: [77.5960, 12.9756] } },
                                            { distance: 0, duration: 0, name: 'Alt Rd', maneuver: { type: 'arrive', location: [77.5946, 12.9797] } }
                                        ] }]
                                    }
                                ]
                            };
                        }
                    };
                }
                return { ok: false, status: 503 };
            },
            setInterval: (fn) => { intervalFns.push(fn); return intervalFns.length; },
            clearInterval: () => {},
            setTimeout,
            clearTimeout,
            console,
            Math,
            Float32Array,
            Array,
            Object,
            Promise,
            Number,
            String,
            Boolean,
            Error,
            JSON,
            Date
        };
        win.localStorage = sb.localStorage;
        win.indexedDB = sb.indexedDB;
        sb.window = win;

        const ctx = vm.createContext(sb);
        for (const rel of [
            'engine/matrix.js', 'engine/preprocessing.js', 'engine/ekf.js', 'engine/alignment.js',
            'engine/map_matcher.js', 'engine/pedestrian.js', 'engine/router.js', 'engine/route_progress.js',
            'device_profiler.js', 'local_map.js', 'map_store.js', 'nav_engine.js', 'app.js'
        ]) {
            vm.runInContext(fs.readFileSync(path.join(WWW, rel), 'utf8'), ctx, { filename: rel });
        }

        async function pushStep(lat, lon, speed = 10, acc = 5, dtMs = 100) {
            nowMs += dtMs;
            if (listeners.imuSample) {
                listeners.imuSample({
                    ax: 0.2, ay: 0.1, az: 9.81, gx: 0.01, gy: 0.01, gz: 0.02,
                    hasAccel: true, hasGyro: true, headingRad: 0, timestamp: nowMs
                });
            }
            if (listeners.gnssFix && acc !== null) {
                listeners.gnssFix({
                    lat, lon, accuracy: acc, speed, speedKnown: true, bearing: 0, bearingKnown: true, timestamp: nowMs
                });
            }
            for (const fn of [...intervalFns]) await fn();
        }

        return { ctx, ttsCalls, getTtsStopCount: () => ttsStopCount, pushStep };
    }

    const sharedIdb = createMockIndexedDb();
    const app1 = mountApp({ sharedIdb, online: true });
    await new Promise(r => setTimeout(r, 30));

    app1.ctx.window.setDestination(12.9797, 77.5946, 'Target Plaza', 'City');
    getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.ok(fetchLog.some(u => u.includes('router.project-osrm.org')));

    await getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(getEl('active-nav-bar').classList.contains('hidden'), false);

    await app1.pushStep(12.9716, 77.5946, 0, 5);
    assert.equal(getEl('active-nav-bar').classList.contains('hidden'), false);

    for (let i = 0; i < 4; i++) {
        await app1.pushStep(12.9756, 77.6020, 12, 5);
    }
    await new Promise(r => setTimeout(r, 20));
    assert.equal(fetchLog.filter(u => u.includes('router.project-osrm.org')).length >= 2, true);
    getEl('btn-exit-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    if (deferResolve) deferResolve();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(getEl('active-nav-bar').classList.contains('hidden'), true);

    getEl('mode-drive-btn')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    const altCards = getEl('route-alternatives-list').children;
    assert.equal(altCards.length, 2);
    altCards[1]._trigger('click');
    await getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    for (let k = 1; k <= 14; k++) {
        const f = k / 14;
        await app1.pushStep(12.9716 + (12.9759 - 12.9716) * f, 77.5946 + (77.5959 - 77.5946) * f, 15, 5, 700);
    }
    await new Promise(r => setTimeout(r, 30));

    const app2 = mountApp({ sharedIdb, online: true });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(getEl('active-nav-bar').classList.contains('hidden'), false);
    assert.ok(!getEl('nav-rem-time').textContent.includes('--'));
    assert.ok(parseInt(getEl('nav-progress-fill').style.width, 10) >= 40);

    for (let k = 1; k <= 16; k++) {
        const f = k / 16;
        await app2.pushStep(12.9759 + (12.9797 - 12.9759) * f, 77.5959 + (77.5946 - 77.5959) * f, 15, 5, 600);
    }
    for (let k = 0; k < 10; k++) {
        await app2.pushStep(12.9797, 77.5946, 0.5, 5, 600);
    }
    await new Promise(r => setTimeout(r, 20));
    assert.equal(getEl('active-nav-bar').classList.contains('hidden'), true);
    assert.equal(app2.ttsCalls[app2.ttsCalls.length - 1], 'You have arrived at your destination');
    assert.equal(app2.getTtsStopCount(), 0);
});

test('background navigation lifecycle runs native IMU inference when hidden, syncs notification actions and permissions, and marks restored sessions stale', async () => {
    const elements = {};
    const makeEl = (id) => {
        const classes = new Set();
        const handlers = {};
        const children = [];
        return {
            id,
            textContent: '',
            innerHTML: '',
            value: '',
            checked: true,
            disabled: false,
            dataset: {},
            style: {},
            children,
            classList: {
                add: (...c) => c.forEach(x => classes.add(x)),
                remove: (...c) => c.forEach(x => classes.delete(x)),
                toggle: (x, force) => {
                    if (force === undefined) {
                        if (classes.has(x)) classes.delete(x);
                        else classes.add(x);
                    } else if (force) classes.add(x);
                    else classes.delete(x);
                },
                contains: (x) => classes.has(x)
            },
            addEventListener: (ev, fn) => {
                handlers[ev] = handlers[ev] || [];
                handlers[ev].push(fn);
            },
            setPointerCapture: () => {},
            focus: () => {},
            querySelectorAll: () => [],
            querySelector: () => makeEl(`${id}_child`),
            appendChild: (ch) => { children.push(ch); },
            _trigger: (ev, payload = {}) => {
                for (const fn of handlers[ev] || []) fn({ target: elements[id], ...payload });
            }
        };
    };
    const getEl = (id) => (elements[id] || (elements[id] = makeEl(id)));

    const contractJson = fs.readFileSync(path.join(WWW, 'model.contract.json'), 'utf8');
    const sharedIdb = createMockIndexedDb();

    function mountBgApp({ online = true } = {}) {
        const bgStartCalls = [];
        const bgUpdateCalls = [];
        let bgStopCount = 0;
        const ttsCalls = [];
        let ttsMuted = false;
        let mapPanCalls = 0;
        let puckMoves = 0;
        const listeners = {};
        const docListeners = {};
        const storage = new Map();
        const intervalFns = [];
        let nowMs = 20000;

        const mockNative = {
            async checkLocationPermission() { return { status: 'precise', fineGranted: true, coarseGranted: true, gpsEnabled: true }; },
            async requestLocationPermission() { return this.checkLocationPermission(); },
            async checkNotificationPermission() { return { granted: false, required: true }; },
            async requestNotificationPermission() { return { granted: false, required: true }; },
            async getCapabilities() {
                return { hasAccelerometer: true, hasGyroscope: true, hasRotationVector: true, online, permission: await this.checkLocationPermission(), storage: { freeBytes: 1e9 } };
            },
            async getStorageStats() { return { freeBytes: 1e9 }; },
            async startSensors() { return { started: true }; },
            async stopSensors() { return { started: false }; },
            async startBackgroundNavigation(opts) { bgStartCalls.push(opts); return { started: true, notificationPermitted: false }; },
            async updateNavigationNotification(opts) { bgUpdateCalls.push(opts); },
            async stopBackgroundNavigation() { bgStopCount++; },
            addListener(name, cb) { listeners[name] = cb; return { remove: () => {} }; }
        };
        const mockTts = {
            async speak({ text }) { if (!ttsMuted) ttsCalls.push(text); },
            async stop() {},
            async setMuted({ muted }) { ttsMuted = Boolean(muted); },
            async getVoices() { return { voices: [{ id: 'offline-en', networkRequired: false }] }; },
            async setVoice() {}
        };

        const win = {
            Capacitor: { Plugins: { XMapsNative: mockNative, XMapsTts: mockTts } },
            navigator: { onLine: online },
            addEventListener: () => {}
        };
        const doc = {
            baseURI: 'https://localhost/',
            readyState: 'complete',
            hidden: false,
            body: makeEl('body'),
            getElementById: getEl,
            querySelectorAll: () => [],
            createElement: (tag) => makeEl(`${tag}_${Math.random()}`),
            addEventListener: (ev, fn) => { docListeners[ev] = fn; }
        };

        const leafletStub = {
            map: () => ({
                on: () => {},
                setView: () => {},
                panTo: () => { mapPanCalls++; },
                fitBounds: () => {},
                getZoom: () => 16,
                getCenter: () => ({ lat: 12.9716, lng: 77.5946 }),
                hasLayer: () => false,
                addLayer: () => {},
                removeLayer: () => {}
            }),
            TileLayer: { extend: (proto) => function T() { Object.assign(this, proto); return { addTo: () => this }; } },
            polyline: () => ({ addTo() { return this; }, bringToFront() {} }),
            marker: () => ({ addTo() { return this; }, setLatLng() { puckMoves++; }, setIcon() {} }),
            divIcon: () => ({}),
            canvas: () => ({}),
            featureGroup: () => ({ addTo() { return this; }, bringToBack() {}, bringToFront() {} }),
            latLngBounds: (c) => c
        };

        const ortMock = {
            env: { wasm: {} },
            Tensor: class T { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
            InferenceSession: {
                async create() {
                    return {
                        inputNames: ['input'],
                        outputNames: ['output'],
                        async run() { return { output: { data: new Float32Array([8.0, 0.0]) } }; }
                    };
                }
            }
        };

        const sb = {
            window: win,
            self: win,
            globalThis: win,
            document: doc,
            navigator: win.navigator,
            L: leafletStub,
            ort: ortMock,
            indexedDB: sharedIdb,
            localStorage: {
                getItem: (k) => (storage.has(k) ? storage.get(k) : null),
                setItem: (k, v) => storage.set(k, String(v)),
                removeItem: (k) => storage.delete(k)
            },
            performance: { now: () => nowMs },
            Blob: class B { constructor(p = []) { this.size = Buffer.byteLength(p.join('')); } },
            URL,
            URLSearchParams,
            AbortController,
            fetch: async (url) => {
                if (url.includes('model.contract.json')) return { ok: true, async json() { return JSON.parse(contractJson); } };
                if (url.includes('model.onnx.data')) return { ok: true, async arrayBuffer() { return new ArrayBuffer(8); } };
                if (url.includes('model.onnx')) return { ok: true, async arrayBuffer() { return new ArrayBuffer(8); } };
                if (url.includes('router.project-osrm.org')) {
                    return {
                        ok: true,
                        async json() {
                            return {
                                code: 'Ok',
                                routes: [{
                                    distance: 800,
                                    duration: 80,
                                    geometry: { coordinates: [[77.5946, 12.9716], [77.5946, 12.9752], [77.5946, 12.9788]] },
                                    legs: [{ steps: [
                                        { distance: 400, duration: 40, name: 'Main St', maneuver: { type: 'depart', location: [77.5946, 12.9716] } },
                                        { distance: 400, duration: 40, name: 'Oak Ave', maneuver: { type: 'turn', modifier: 'right', location: [77.5946, 12.9752] } },
                                        { distance: 0, duration: 0, name: 'Oak Ave', maneuver: { type: 'arrive', location: [77.5946, 12.9788] } }
                                    ] }]
                                }]
                            };
                        }
                    };
                }
                return { ok: false, status: 503 };
            },
            setInterval: (fn) => { intervalFns.push(fn); return intervalFns.length; },
            clearInterval: () => {},
            setTimeout,
            clearTimeout,
            console,
            Math,
            Float32Array,
            Array,
            Object,
            Promise,
            Number,
            String,
            Boolean,
            Error,
            JSON,
            Date
        };
        win.localStorage = sb.localStorage;
        win.indexedDB = sb.indexedDB;
        sb.window = win;

        const ctx = vm.createContext(sb);
        for (const rel of [
            'engine/matrix.js', 'engine/preprocessing.js', 'engine/ekf.js', 'engine/alignment.js',
            'engine/map_matcher.js', 'engine/pedestrian.js', 'engine/router.js', 'engine/route_progress.js',
            'device_profiler.js', 'local_map.js', 'map_store.js', 'nav_engine.js', 'app.js'
        ]) {
            vm.runInContext(fs.readFileSync(path.join(WWW, rel), 'utf8'), ctx, { filename: rel });
        }

        const stepImuOnly = async (i, dtMs = 100) => {
            nowMs += dtMs;
            if (listeners.imuSample) {
                listeners.imuSample({
                    ax: 0.9 * Math.sin(i * 0.4), ay: 0.25 * Math.cos(i * 0.3), az: 9.81 + 0.5 * Math.sin(i * 0.5),
                    gx: 0.02, gy: 0.01, gz: 0.12, hasAccel: true, hasGyro: true, headingRad: 0, timestamp: nowMs
                });
            }
            if (!doc.hidden) {
                for (const fn of [...intervalFns]) await fn();
            } else {
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            }
        };

        return {
            ctx, doc, docListeners, listeners, bgStartCalls, bgUpdateCalls, ttsCalls,
            getBgStopCount: () => bgStopCount,
            getMapPanCalls: () => mapPanCalls,
            getPuckMoves: () => puckMoves,
            isTtsMuted: () => ttsMuted,
            stepImuOnly,
            pushGnss: (lat, lon, acc = 5, speed = 8) => {
                if (listeners.gnssFix) listeners.gnssFix({ lat, lon, accuracy: acc, speed, speedKnown: true, bearing: 0, bearingKnown: true, timestamp: nowMs });
            },
            triggerCmd: async (ev) => { if (listeners.navigationCommand) await listeners.navigationCommand(ev); },
            triggerProvider: (enabled) => { if (listeners.providerState) listeners.providerState({ enabled }); },
            advanceMs: (ms) => { nowMs += ms; }
        };
    }

    const app = mountBgApp({ online: true });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(app.bgStartCalls.length, 0);

    app.ctx.window.setDestination(12.9788, 77.5946, 'Hospital Gate', 'City');
    getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    assert.equal(app.bgStartCalls.length, 1);

    app.pushGnss(12.9716, 77.5946, 5, 8);
    await app.stepImuOnly(0);

    app.doc.hidden = true;
    if (app.docListeners.visibilitychange) app.docListeners.visibilitychange();
    const pansBeforeBg = app.getMapPanCalls();
    const pucksBeforeBg = app.getPuckMoves();

    for (let i = 1; i <= 205; i++) {
        if (i <= 5) app.pushGnss(12.9716 + i * 0.00003, 77.5946, 5, 8);
        if (i === 5) app.advanceMs(4000);
        await app.stepImuOnly(i, 100);
    }
    await new Promise(r => setTimeout(r, 20));

    assert.equal(app.getMapPanCalls(), pansBeforeBg);
    assert.equal(app.getPuckMoves(), pucksBeforeBg);
    assert.ok(app.bgUpdateCalls.some(u => u.positioningMode === 'Dead Reckoning'));

    app.triggerProvider(false);
    assert.equal(app.bgUpdateCalls[app.bgUpdateCalls.length - 1].positioningMode, 'Navigation Interrupted');
    app.triggerProvider(true);

    await app.triggerCmd({ action: 'toggleMute', muted: true });
    assert.equal(getEl('setting-voice').checked, false);
    assert.equal(getEl('icon-voice-off').classList.contains('hidden'), false);

    await app.triggerCmd({ action: 'toggleMute', muted: false });
    assert.equal(getEl('setting-voice').checked, true);
    assert.equal(getEl('icon-voice-off').classList.contains('hidden'), true);

    const restored = mountBgApp({ online: false });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(restored.bgStartCalls.length, 1);
    assert.equal(restored.bgStartCalls[0].positioningMode, 'Position Uncertain');
    assert.equal(getEl('nav-mode-badge').textContent, 'Uncertain');

    await restored.triggerCmd({ action: 'end' });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(restored.getBgStopCount(), 1);
    assert.equal(getEl('active-nav-bar').classList.contains('hidden'), true);
});
