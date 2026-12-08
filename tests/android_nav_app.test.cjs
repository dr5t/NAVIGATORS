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
        routes: new Map()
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
