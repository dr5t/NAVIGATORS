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
        corridors: new Map(),
        trips: new Map()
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
        TextDecoder,
        TextEncoder,
        Uint8Array,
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
        Date,
        Set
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
        'engine/route_prefs.js',
        'engine/speed_limit.js',
        'engine/theme_manager.js',
        'engine/traffic_service.js',
        'engine/vehicle_energy.js',
        'engine/collections_io.js',
        'engine/i18n.js',
        'engine/voice_commands.js',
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
            featureGroup: (items = []) => ({ addTo() { (items || []).forEach(it => { if (it && it.color) polylineObjects.push(it); }); return this; }, bringToBack() {}, bringToFront() {} }),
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
            'engine/map_matcher.js', 'engine/pedestrian.js', 'engine/router.js', 'engine/route_progress.js', 'engine/route_prefs.js', 'engine/speed_limit.js', 'engine/theme_manager.js', 'engine/trip_history.js',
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

test('saved places validate coordinates, prevent duplicates, support rename/delete, and persist locally', () => {
    const rt1 = loadAppRuntime();
    const store1 = new rt1.ctx.window.XMapsMapStore(100);

    assert.throws(() => store1.savePlace({ name: 'Bad', lat: 95, lon: 77 }), /valid location/i);
    assert.equal(store1.toggleSavedPlace({ name: 'Bad Lon', lat: 12.9, lon: 185 }), false);
    for (const invalid of [null, '', '  ', false, [], {}]) {
        assert.throws(() => store1.savePlace({ lat: invalid, lon: 77 }), /valid location/i);
        assert.throws(() => store1.savePlace({ lat: 12, lon: invalid }), /valid location/i);
    }
    assert.equal(store1.getSavedPlaces().length, 0);

    const first = store1.savePlace({ name: '  Central Station  ', address: 'MG Road', lat: 12.9716, lon: 77.5946, category: 'saved' });
    assert.equal(first.created, true);
    assert.equal(first.place.name, 'Central Station');
    assert.equal(first.place.category, 'saved');

    const dup = store1.savePlace({ name: 'Central Hub', address: 'Main Ave', lat: 12.971604, lon: 77.594601 });
    assert.equal(dup.created, false);
    assert.equal(store1.getSavedPlaces().length, 1);
    assert.equal(store1.findSavedPlace(12.9716, 77.5946).name, 'Central Hub');

    const renamed = store1.renameSavedPlace(first.place.id, 'City Terminal', 'favourite');
    assert.equal(renamed.name, 'City Terminal');
    assert.equal(renamed.category, 'favourite');

    const persistedRaw = rt1.ctx.localStorage.getItem('xmaps_saved_places');
    const rt2 = loadAppRuntime();
    rt2.ctx.localStorage.setItem('xmaps_saved_places', persistedRaw);
    const store2 = new rt2.ctx.window.XMapsMapStore(100);
    assert.equal(store2.getSavedPlaces().length, 1);
    assert.equal(store2.findSavedPlace(12.9716, 77.5946).name, 'City Terminal');

    assert.equal(store2.deleteSavedPlace(first.place.id), true);
    assert.equal(store2.getSavedPlaces().length, 0);
});

test('home and work anchors support assign, edit, replace, remove, restart persistence, and offline quick routing', async () => {
    const rt = loadAppRuntime();
    const store = new rt.ctx.window.XMapsMapStore(100);

    const home1 = store.setHome({ name: 'Home Flat', address: '12th Main', lat: 12.9716, lon: 77.5946 });
    const work1 = store.setWork({ name: 'Tech Park', address: 'Outer Ring', lat: 12.9797, lon: 77.5946 });
    assert.equal(home1.category, 'home');
    assert.equal(work1.category, 'work');
    assert.equal(store.getSavedPlaces().length, 2);

    const renamedHome = store.renameSavedPlace('home', 'Residence');
    assert.equal(renamedHome.name, 'Residence');
    assert.equal(store.getHome().name, 'Residence');

    const home2 = store.setHome({ name: 'New Villa', address: 'Lake Road', lat: 12.9735, lon: 77.5955 });
    assert.equal(store.getHome().name, 'New Villa');
    assert.equal(store.getSavedPlaces().filter(p => p.category === 'home').length, 1);
    assert.equal(home2.key, store._coordKey(12.9735, 77.5955));

    assert.equal(store.removeWork(), true);
    assert.equal(store.getWork(), null);
    assert.equal(store.getSavedPlaces().some(p => p.category === 'work'), false);

    store.setWork({ name: 'Same Address', lat: home2.lat, lon: home2.lon });
    assert.equal(store.getSavedPlaces().filter(p => p.key === home2.key).length, 2);
    assert.equal(store.removeWork(), true);
    assert.equal(store.getHome().name, 'New Villa');
    store.setWork({ name: 'Other Address', lat: 13, lon: 77 });
    assert.equal(store.toggleSavedPlace({ lat: 13, lon: 77 }), false);
    assert.equal(store.getWork(), null);

    const mapEls = new Map();
    const mk = id => {
        const el = {
            id, textContent: '', value: '', checked: false, disabled: false, innerHTML: '', style: {}, dataset: {}, children: [],
            classList: { _s: new Set(), add(c){this._s.add(c);}, remove(c){this._s.delete(c);}, toggle(c,f){ if(f===undefined){if(this._s.has(c))this._s.delete(c);else this._s.add(c);} else if(f)this._s.add(c); else this._s.delete(c); }, contains(c){return this._s.has(c);} },
            _h: {}, addEventListener(e, fn){(this._h[e]=this._h[e]||[]).push(fn);},
            _trigger(e, ev={}){ return Promise.all((this._h[e]||[]).map(fn => fn(ev))); },
            appendChild(c){this.children.push(c);}, querySelector(){return mk('_q');}, querySelectorAll(){return [];},
            focus(){}, setAttribute(){}, removeAttribute(){}
        };
        return el;
    };
    const getEl = id => { if (!mapEls.has(id)) mapEls.set(id, mk(id)); return mapEls.get(id); };
    const sharedStorage = new Map();
    sharedStorage.set('xmaps_home_place', rt.ctx.localStorage.getItem('xmaps_home_place'));
    sharedStorage.set('xmaps_saved_places', rt.ctx.localStorage.getItem('xmaps_saved_places'));

    const vmContext = vm.createContext({
        console, Math, Date, JSON, Promise, Number, String, Boolean, Array, Object, Set, Map, Error,
        RegExp, URLSearchParams, URL, AbortController, encodeURIComponent,
        self: {},
        document: {
            baseURI: 'https://localhost/',
            readyState: 'complete',
            hidden: false,
            body: mk('body'),
            getElementById: getEl,
            querySelectorAll: () => [],
            createElement: (t) => mk(t),
            addEventListener: () => {}
        },
        navigator: { onLine: false, geolocation: { watchPosition(){ return 1; }, clearWatch(){} } },
        localStorage: {
            getItem: k => (sharedStorage.has(k) ? sharedStorage.get(k) : null),
            setItem: (k, v) => sharedStorage.set(k, String(v)),
            removeItem: k => sharedStorage.delete(k)
        },
        indexedDB: createMockIndexedDb(),
        Blob: class MockBlob { constructor(p=[]){ this.size = Buffer.byteLength(p.join('')); } },
        fetch: async () => { throw new Error('offline'); },
        performance: { now: () => 1000 },
        setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
        L: {
            map: () => ({ setView(){}, panTo(){}, fitBounds(){}, on(){}, addLayer(){}, removeLayer(){}, hasLayer(){return false;}, getCenter(){return {lat:12.9716,lng:77.5946};}, getZoom(){return 16;} }),
            TileLayer: { extend: (proto) => function T() { Object.assign(this, proto); return { addTo: () => this }; } },
            polyline: () => ({ addTo(){return this;}, bringToFront(){} }),
            circleMarker: () => ({ addTo(){return this;}, setLatLng(){} }),
            marker: () => ({ addTo(){return this;}, setLatLng(){}, setIcon(){}, on(){} }),
            featureGroup: () => ({ addTo(){return this;}, bringToBack(){}, bringToFront(){} }),
            divIcon: () => ({}),
            canvas: () => ({}),
            latLngBounds: c => c
        },
        ort: { env: { wasm: {} }, InferenceSession: { create: async () => ({ run: async () => ({}) }) }, Tensor: class {} },
        window: {},
        addEventListener: () => {}
    });
    vmContext.window = vmContext;
    vmContext.self = vmContext;
    vmContext.globalThis = vmContext;
    for (const rel of [
        'engine/matrix.js', 'engine/preprocessing.js', 'engine/ekf.js', 'engine/alignment.js',
        'engine/map_matcher.js', 'engine/pedestrian.js', 'engine/router.js', 'engine/route_progress.js', 'engine/route_prefs.js', 'engine/speed_limit.js', 'engine/theme_manager.js', 'engine/trip_history.js',
        'engine/traffic_service.js',
        'engine/vehicle_energy.js',
        'engine/collections_io.js',
        'engine/i18n.js',
        'engine/voice_commands.js',
        'device_profiler.js', 'local_map.js', 'map_store.js', 'nav_engine.js', 'app.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(WWW, rel), 'utf8'), vmContext, { filename: rel });
    }
    await getEl('btn-open-search')._trigger('click');
    assert.equal(getEl('shortcut-home-label').textContent, 'Home · New Villa');
    await getEl('btn-shortcut-home')._trigger('click');
    assert.equal(getEl('dest-title').textContent, 'New Villa');
    assert.equal(getEl('btn-dest-home').textContent, 'Home ✓');
});

test('favourites and recent destinations toggle, deduplicate, bound growth, delete, and clear cleanly', () => {
    const rt = loadAppRuntime();
    const store = new rt.ctx.window.XMapsMapStore(100);

    const cafe = { name: 'Corner Cafe', address: 'Church St', lat: 12.9742, lon: 77.6012 };
    assert.equal(store.toggleFavouritePlace(cafe), true);
    assert.equal(store.isPlaceFavourite(cafe.lat, cafe.lon), true);
    assert.equal(store.getFavouritePlaces().length, 1);

    const home = store.setHome({ name: 'My Home', lat: 12.9716, lon: 77.5946 });
    assert.equal(store.toggleFavouritePlace(home), true);
    assert.equal(store.getHome().isFavourite, true);
    assert.equal(store.getHome().category, 'home');
    assert.equal(store.toggleFavouritePlace(home), false);
    assert.equal(store.getHome().category, 'home');
    assert.equal(store.getFavouritePlaces().length, 1);

    for (let i = 0; i < 25; i++) {
        store.recordRecentDestination({ name: `Stop ${i}`, lat: 12.9 + i * 0.001, lon: 77.5 + i * 0.001 });
    }
    assert.equal(store.getRecentDestinations().length, 20);
    assert.equal(store.getRecentDestinations()[0].name, 'Stop 24');

    store.recordRecentDestination({ name: 'Stop 20 Updated', lat: 12.92, lon: 77.52 });
    const recents = store.getRecentDestinations();
    assert.equal(recents.length, 20);
    assert.equal(recents[0].name, 'Stop 20 Updated');

    assert.equal(store.deleteRecentDestination(recents[0].key), true);
    assert.equal(store.getRecentDestinations().length, 19);
    store.clearRecentDestinations();
    assert.equal(store.getRecentDestinations().length, 0);

    store.addRecentSearch({ name: 'Park', lat: 12.975, lon: 77.595 });
    assert.equal(store.deleteRecentSearch('12.97500,77.59500'), true);
    store.addRecentSearch({ name: 'Mall', lat: 12.976, lon: 77.596 });
    store.addRecentSearch({ name: 'Mall', lat: 13.976, lon: 78.596 });
    assert.equal(store.getRecentSearches().length, 2);
    store.clearRecentSearches();
    assert.equal(store.getRecentSearches().length, 0);
});

function createInteractiveDomHarness({ sharedStorage = new Map(), sharedIdb = createMockIndexedDb(), online = false, fetchImpl, systemPrefersDark = false } = {}) {
    const mapEls = new Map();
    const mk = (id) => {
        const sub = new Map();
        return {
            id, textContent: '', value: '', checked: false, disabled: false, _html: '',
            get innerHTML() { return this._html; },
            set innerHTML(v) { this._html = String(v); if (this._html === '') this.children.length = 0; },
            style: {}, dataset: {}, children: [],
            classList: {
                _s: new Set(),
                add(c) { this._s.add(c); },
                remove(c) { this._s.delete(c); },
                toggle(c, f) { if (f === undefined) { if (this._s.has(c)) this._s.delete(c); else this._s.add(c); } else if (f) this._s.add(c); else this._s.delete(c); },
                contains(c) { return this._s.has(c); }
            },
            _h: {},
            addEventListener(e, fn) { (this._h[e] = this._h[e] || []).push(fn); },
            _trigger(e, ev = {}) { return Promise.all((this._h[e] || []).map(fn => fn({ stopPropagation() {}, ...ev }))); },
            appendChild(c) { this.children.push(c); },
            querySelector(sel) { if (!sub.has(sel)) sub.set(sel, mk(`${id}:${sel}`)); return sub.get(sel); },
            querySelectorAll() { return []; },
            focus() {}, setAttribute() {}, removeAttribute() {}
        };
    };
    const getEl = id => { if (!mapEls.has(id)) mapEls.set(id, mk(id)); return mapEls.get(id); };
    const savedTabAll = mk('saved-tab-all'); savedTabAll.dataset.savedFilter = 'all';
    const savedTabFav = mk('saved-tab-fav'); savedTabFav.dataset.savedFilter = 'favourites';
    const savedTabRec = mk('saved-tab-rec'); savedTabRec.dataset.savedFilter = 'recent';
    const bottomSaved = mk('bottom-saved'); bottomSaved.dataset.tab = 'saved';
    const bottomExplore = mk('bottom-explore'); bottomExplore.dataset.tab = 'explore';
    const bottomTrips = mk('bottom-trips'); bottomTrips.dataset.tab = 'trips';
    const tripPeriodDaily = mk('trip-period-daily'); tripPeriodDaily.dataset.period = 'daily';
    const tripPeriodWeekly = mk('trip-period-weekly'); tripPeriodWeekly.dataset.period = 'weekly';
    const tripPeriodMonthly = mk('trip-period-monthly'); tripPeriodMonthly.dataset.period = 'monthly';
    const tripPeriodLifetime = mk('trip-period-lifetime'); tripPeriodLifetime.dataset.period = 'lifetime';
    const modeDrive = getEl('mode-drive-btn'); modeDrive.dataset.mode = 'driving';
    const modeWalk = getEl('mode-walk-btn'); modeWalk.dataset.mode = 'walking';
    const themeAuto = getEl('theme-opt-auto'); themeAuto.dataset.themeMode = 'auto';
    const themeLight = getEl('theme-opt-light'); themeLight.dataset.themeMode = 'light';
    const themeDark = getEl('theme-opt-dark'); themeDark.dataset.themeMode = 'dark';
    const docRoot = mk('html');
    const mediaListeners = [];

    const polylineStyles = [];
    const polylineObjects = [];
    let mapInitCount = 0;
    const systemUiCalls = [];
    const mapHandlers = {};
    const listeners = {};
    const intervalFns = [];
    let nowMs = 10000;
    const ttsCalls = [];
    let currentLocation = null;
    let currentSystemDark = systemPrefersDark;
    const vmContext = vm.createContext({
        console, Math, Date, JSON, Promise, Number, String, Boolean, Array, Object, Set, Map, Error,
        RegExp, URLSearchParams, URL, AbortController, encodeURIComponent,
        document: {
            baseURI: 'https://localhost/',
            readyState: 'complete',
            hidden: false,
            documentElement: docRoot,
            body: mk('body'),
            getElementById: getEl,
            querySelectorAll: (sel) => {
                if (sel === '.saved-tab-btn') return [savedTabAll, savedTabFav, savedTabRec];
                if (sel === '.bottom-tab') return [bottomExplore, bottomSaved, bottomTrips];
                if (sel === '.trip-period-btn') return [tripPeriodDaily, tripPeriodWeekly, tripPeriodMonthly, tripPeriodLifetime];
                if (sel === '.mode-tab') return [modeDrive, modeWalk];
                if (sel === '.theme-option') return [themeAuto, themeLight, themeDark];
                return [];
            },
            createElement: (t) => mk(`${t}_${Math.random()}`),
            addEventListener: () => {}
        },
        navigator: { onLine: online, geolocation: { watchPosition() { return 1; }, clearWatch() {} } },
        localStorage: {
            getItem: k => (sharedStorage.has(k) ? sharedStorage.get(k) : null),
            setItem: (k, v) => sharedStorage.set(k, String(v)),
            removeItem: k => sharedStorage.delete(k)
        },
        indexedDB: sharedIdb,
        Blob: class MockBlob { constructor(p = []) { this.size = Buffer.byteLength(p.join('')); } },
        TextDecoder,
        TextEncoder,
        Uint8Array,
        fetch: fetchImpl || (async () => { throw new Error('offline'); }),
        matchMedia: () => ({
            matches: currentSystemDark,
            addEventListener: (_ev, fn) => mediaListeners.push(fn),
            addListener: (fn) => mediaListeners.push(fn)
        }),
        XMapsSystemUi: { setDarkTheme(dark) { systemUiCalls.push(Boolean(dark)); } },
        performance: { now: () => nowMs },
        setTimeout, clearTimeout, setInterval: (fn) => { intervalFns.push(fn); return intervalFns.length; }, clearInterval: () => {},
        Capacitor: {
            Plugins: {
                XMapsNative: {
                    async checkLocationPermission() { return { status: 'precise', fineGranted: true, coarseGranted: true }; },
                    async requestLocationPermission() { return this.checkLocationPermission(); },
                    async getCapabilities() { return { hasAccelerometer: true, hasGyroscope: true, hasRotationVector: true, online, permission: { status: 'precise' }, storage: { freeBytes: 1e9 } }; },
                    async getStorageStats() { return { freeBytes: 1e9 }; },
                    async startSensors() { return { started: true }; },
                    async stopSensors() { return { started: false }; },
                    addListener(name, cb) { listeners[name] = cb; return { remove: () => {} }; }
                },
                XMapsTts: { async speak({ text }) { ttsCalls.push(text); }, async stop() {}, async getVoices() { return { voices: [] }; }, async setVoice() {} }
            }
        },
        L: {
            map: () => {
                mapInitCount++;
                return { setView() {}, panTo() {}, fitBounds() {}, on(e, fn) { (mapHandlers[e] = mapHandlers[e] || []).push(fn); }, addLayer() {}, removeLayer() {}, hasLayer() { return false; }, getCenter() { return currentLocation || { lat: 12.9716, lng: 77.5946 }; }, getZoom() { return 16; } };
            },
            TileLayer: { extend: (proto) => function T() { Object.assign(this, proto); return { addTo: () => this }; } },
            polyline: (_c, opts) => {
                const handlers = {};
                const line = {
                    color: opts?.color,
                    addTo() { polylineObjects.push(this); return this; },
                    bringToFront() {},
                    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
                    _trigger(ev) { return Promise.all((handlers[ev] || []).map(fn => fn())); },
                    setStyle(s) { if (s?.color) { this.color = s.color; polylineStyles.push(s.color); } }
                };
                return line;
            },
            circleMarker: () => ({ addTo() { return this; }, setLatLng() {} }),
            marker: () => ({ addTo() { return this; }, setLatLng() {}, setIcon() {}, on() {} }),
            featureGroup: (items = []) => ({ addTo() { (items || []).forEach(it => { if (it && it.color) polylineObjects.push(it); }); return this; }, bringToBack() {}, bringToFront() {} }),
            divIcon: () => ({}), canvas: () => ({}), latLngBounds: c => c
        },
        ort: { env: { wasm: {} }, InferenceSession: { create: async () => ({ run: async () => ({}) }) }, Tensor: class {} },
        window: {}, self: {}, addEventListener: () => {}
    });
    vmContext.window = vmContext;
    vmContext.self = vmContext;
    vmContext.globalThis = vmContext;
    for (const rel of [
        'engine/matrix.js', 'engine/preprocessing.js', 'engine/ekf.js', 'engine/alignment.js',
        'engine/map_matcher.js', 'engine/pedestrian.js', 'engine/router.js', 'engine/route_progress.js', 'engine/route_prefs.js', 'engine/speed_limit.js', 'engine/theme_manager.js', 'engine/trip_history.js',
        'engine/traffic_service.js',
        'engine/vehicle_energy.js',
        'engine/collections_io.js',
        'engine/i18n.js',
        'engine/voice_commands.js',
        'device_profiler.js', 'local_map.js', 'map_store.js', 'nav_engine.js', 'app.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(WWW, rel), 'utf8'), vmContext, { filename: rel });
    }
    async function pushStep(lat, lon, speed = 10, acc = 5, dtMs = 200) {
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
    return {
        ctx: vmContext, getEl, savedTabAll, savedTabFav, savedTabRec, bottomSaved, bottomTrips,
        tripPeriodDaily, tripPeriodWeekly, tripPeriodMonthly, tripPeriodLifetime, ttsCalls, mapHandlers, pushStep,
        sharedStorage, sharedIdb, systemUiCalls, polylineStyles, polylineObjects, getMapInitCount: () => mapInitCount,
        triggerSystemDark: (d) => { currentSystemDark = Boolean(d); mediaListeners.forEach(fn => fn({ matches: currentSystemDark })); }
    };
}

test('saved places UI supports filtering, inline favourite/rename/delete, anchor removal, and clearing history', async () => {
    const ui = createInteractiveDomHarness();
    const { ctx, getEl, savedTabFav, savedTabRec, bottomSaved } = ui;

    ctx.window.setDestination(12.9716, 77.5946, 'Library', 'MG Road');
    await getEl('btn-dest-fav')._trigger('click');
    assert.equal(getEl('btn-dest-fav').textContent, 'Favourited ★');
    await getEl('btn-dest-home')._trigger('click');

    ctx.window.setDestination(12.9788, 77.6055, 'Office Tower', 'Whitefield');
    await getEl('btn-dest-work')._trigger('click');

    await bottomSaved._trigger('click');
    assert.equal(getEl('saved-modal').classList.contains('hidden'), false);
    assert.equal(getEl('saved-anchors-row').children.length, 2);
    assert.equal(getEl('saved-places-list').children.length, 2);

    await savedTabFav._trigger('click');
    assert.equal(getEl('saved-places-list').children.length, 1);

    const favRow = getEl('saved-places-list').children[0];
    await favRow.querySelector('.btn-row-rename')._trigger('click');
    assert.equal(getEl('saved-rename-bar').classList.contains('hidden'), false);
    getEl('saved-rename-input').value = 'Home Library';
    await getEl('btn-save-rename')._trigger('click');
    assert.equal(getEl('saved-rename-bar').classList.contains('hidden'), true);
    assert.equal(getEl('saved-places-list').children[0].querySelector('.result-title').textContent, 'Home Library');

    const workCard = getEl('saved-anchors-row').children[1];
    await workCard.querySelector('.btn-anchor-remove')._trigger('click');
    assert.equal(getEl('saved-anchors-row').children[1].querySelector('.saved-anchor-sub').textContent, 'Not set');

    await getEl('btn-open-search')._trigger('click');
    assert.ok(getEl('search-results-list').children.length >= 1);

    await savedTabRec._trigger('click');
    assert.equal(getEl('btn-clear-recent').classList.contains('hidden'), true);

    await bottomSaved._trigger('click');
    const savedStore = new ctx.XMapsMapStore(100);
    savedStore.recordRecentDestination({ name: 'Airport', lat: 13.1986, lon: 77.7066 });
    await savedTabRec._trigger('click');
    assert.equal(getEl('btn-clear-recent').classList.contains('hidden'), false);
    assert.equal(getEl('saved-places-list').children.length, 1);
    await getEl('btn-clear-recent')._trigger('click');
    assert.equal(savedStore.getRecentDestinations().length, 0);
});

test('saved places stay local without network and auto-load covering offline regions for routing', async () => {
    const externalUrls = [];
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();

    const ui = createInteractiveDomHarness({
        sharedStorage,
        sharedIdb,
        online: false,
        fetchImpl: async (url) => {
            if (!String(url).startsWith('./')) externalUrls.push(String(url));
            throw new Error('Network disabled');
        }
    });
    const { ctx, getEl } = ui;
    const store = new ctx.XMapsMapStore(100);
    const scale = 6371000 * Math.PI / 180;
    const originLat = 12.9716;
    const originLon = 77.5946;
    const midLat = 12.9736;
    const destLat = 12.9756;
    const destLon = 77.5946;
    const toLocal = (la, lo) => [(lo - originLon) * scale * Math.cos(originLat * Math.PI / 180), (la - originLat) * scale];
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_cov',
        name: 'Bengaluru Core',
        origin: { lat: originLat, lon: originLon },
        radiusMeters: 2000,
        bbox: [12.95, 77.57, 13.0, 77.62],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 1024,
        roadCount: 2,
        poiCount: 0,
        data: {
            origin: { lat: originLat, lon: originLon },
            bounds: [12.95, 77.57, 13.0, 77.62],
            roads: [
                { id: 'r1', name: 'MG Road South', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(originLat, originLon), toLocal(midLat, destLon)] },
                { id: 'r2', name: 'MG Road North', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(midLat, destLon), toLocal(destLat, destLon)] }
            ],
            pois: []
        }
    }));

    store.setHome({ name: 'Home Base', address: 'MG Road', lat: destLat, lon: destLon });
    assert.deepEqual(externalUrls, []);

    await getEl('btn-shortcut-home')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(externalUrls, []);
    assert.equal(getEl('dest-offline-coverage').textContent, 'Covered by offline map');
    assert.match(getEl('route-status-text').textContent, /Offline A\* road route ready/i);
    assert.equal(getEl('btn-start-navigation').disabled, false);

    ctx.window.setDestination(13.5, 78.5, 'Far Uncovered', 'Outside region');
    await getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.match(getEl('route-status-text').textContent, /download a map region/i);
    assert.equal(getEl('btn-start-navigation').disabled, true);
    assert.deepEqual(externalUrls, []);
});

test('multi-stop data model validates stops, reorders/edits cleanly, caps stops, and persists across restart', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const ui1 = createInteractiveDomHarness({ sharedStorage, sharedIdb });
    const store1 = new ui1.ctx.XMapsMapStore(100);

    ui1.ctx.window.setDestination(12.99, 77.61, 'Final Dest', 'End St');
    const s1 = ui1.ctx.window.xmapsStops.add({ name: 'Fuel Stop', lat: 12.975, lon: 77.595 });
    const s2 = ui1.ctx.window.xmapsStops.add({ name: 'Coffee Stop', lat: 12.98, lon: 77.6 });
    assert.ok(s1 && s2);
    assert.equal(ui1.ctx.window.xmapsStops.getAll().length, 2);

    assert.equal(ui1.ctx.window.xmapsStops.move(1, 0), true);
    assert.equal(ui1.ctx.window.xmapsStops.getAll()[0].name, 'Coffee Stop');
    const edited = ui1.ctx.window.xmapsStops.edit(0, { name: 'Roastery' });
    assert.equal(edited.name, 'Roastery');
    assert.equal(ui1.ctx.window.xmapsStops.getRemainingWaypoints().map(w => w.name).join(','), 'Roastery,Fuel Stop,Final Dest');

    assert.equal(ui1.ctx.window.xmapsStops.remove(1), true);
    assert.equal(ui1.ctx.window.xmapsStops.getAll().length, 1);

    for (let i = 0; i < 10; i++) {
        ui1.ctx.window.xmapsStops.add({ name: `Extra ${i}`, lat: 12.91 + i * 0.002, lon: 77.51 + i * 0.002 });
    }
    assert.equal(ui1.ctx.window.xmapsStops.getAll().length, 8);
    assert.equal(ui1.ctx.window.xmapsStops.add({ name: 'Overflow', lat: 12.999, lon: 77.599 }), false);

    await store1.saveNavigation('last_navigation', {
        destination: { name: 'Final Dest', lat: 12.99, lon: 77.61 },
        stops: ui1.ctx.window.xmapsStops.getAll(),
        activeStopIdx: 1,
        optimizeStops: true,
        mode: 'driving',
        routes: [{
            distance_m: 1200, duration_s: 90,
            coordinates: [[12.9716, 77.5946], [12.99, 77.61]],
            steps: [{ instruction: 'Drive', distance_m: 1200, duration_s: 90, location: [12.9716, 77.5946] }]
        }]
    });

    const ui2 = createInteractiveDomHarness({ sharedStorage, sharedIdb });
    const store2 = new ui2.ctx.XMapsMapStore(100);
    const restoredDraft = store2.getStopsDraft();
    assert.equal(restoredDraft.stops.length, 8);
    const restoredNav = await store2.getNavigation('last_navigation');
    assert.equal(restoredNav.activeStopIdx, 1);
    assert.equal(restoredNav.optimizeStops, true);
    assert.equal(restoredNav.stops.length, 8);
});

test('multi-stop UI adds stops from saved places, search, map selection, reorders, optimizes toggle, and deletes', async () => {
    const ui = createInteractiveDomHarness();
    const { ctx, getEl, mapHandlers } = ui;
    const store = new ctx.XMapsMapStore(100);
    store.setWork({ name: 'Tech Park', lat: 12.978, lon: 77.602 });
    store.recordRecentDestination({ name: 'Bakery', lat: 12.974, lon: 77.596 });

    ctx.window.setDestination(12.99, 77.61, 'Final Airport', 'Devanhalli');
    await getEl('btn-dest-directions')._trigger('click');

    await getEl('btn-add-stop')._trigger('click');
    await getEl('btn-shortcut-work')._trigger('click');
    assert.equal(getEl('route-stops-list').children.length, 1);

    await getEl('btn-add-stop')._trigger('click');
    await getEl('btn-choose-on-map')._trigger('click');
    await Promise.all((mapHandlers.click || []).map(fn => fn({ latlng: { lat: 12.976, lng: 77.598 } })));
    assert.equal(getEl('route-stops-list').children.length, 2);
    assert.equal(getEl('btn-optimize-stops').classList.contains('hidden'), false);

    const row2 = getEl('route-stops-list').children[1];
    await row2.querySelector('.btn-stop-up')._trigger('click');
    assert.equal(ctx.window.xmapsStops.getAll()[0].name, 'Stop (12.9760, 77.5980)');

    await getEl('btn-optimize-stops')._trigger('click');
    assert.equal(getEl('btn-optimize-stops').classList.contains('active'), true);

    await getEl('route-stops-list').children[0].querySelector('.btn-stop-del')._trigger('click');
    assert.equal(getEl('route-stops-list').children.length, 1);
    assert.equal(getEl('btn-optimize-stops').classList.contains('hidden'), true);
});

test('multi-stop routing calculates per-leg segments, combined totals, offline A* fallback, and preserves final destination when optimizing', async () => {
    const rt = loadAppRuntime();
    const { NavigatorsRouter, LocalMap } = rt.ctx.window;
    const origin = { name: 'Start', lat: 12.9716, lon: 77.5946 };
    const farStop = { name: 'Far North', lat: 12.9890, lon: 77.5946 };
    const nearStop = { name: 'Near Mid', lat: 12.9740, lon: 77.5946 };
    const finalDest = { name: 'Terminal', lat: 12.9950, lon: 77.5946 };

    const optimized = NavigatorsRouter.optimizeStopOrder(origin, [farStop, nearStop], finalDest);
    assert.equal(optimized[0].name, 'Near Mid');
    assert.equal(optimized[1].name, 'Far North');

    let lastOnlineUrl = '';
    const rtr = new NavigatorsRouter();
    rtr.routeOnlineMultiStop = async (wps, mode) => {
        lastOnlineUrl = wps.map(w => w.name).join('->');
        return NavigatorsRouter.prototype.routeOnlineMultiStop.call({
            baseUrl: 'https://router.project-osrm.org/route/v1',
            _parseOsrmStep: rtr._parseOsrmStep.bind(rtr)
        }, wps, mode);
    };
    const onlineStubRouter = new NavigatorsRouter();
    const ui = createInteractiveDomHarness({
        online: true,
        fetchImpl: async (url) => {
            if (!String(url).includes('router.project-osrm.org')) throw new Error('unexpected');
            return {
                ok: true,
                async json() {
                    return {
                        code: 'Ok',
                        routes: [{
                            distance: 2600,
                            duration: 210,
                            geometry: { coordinates: [[77.5946, 12.9716], [77.5946, 12.9740], [77.5946, 12.9890], [77.5946, 12.9950]] },
                            legs: [
                                { distance: 400, duration: 40, steps: [{ distance: 400, duration: 40, name: 'Leg1 Rd', maneuver: { type: 'depart', location: [77.5946, 12.9716] } }, { distance: 0, duration: 0, name: 'Leg1', maneuver: { type: 'arrive', location: [77.5946, 12.9740] } }] },
                                { distance: 1500, duration: 110, steps: [{ distance: 1500, duration: 110, name: 'Leg2 Rd', maneuver: { type: 'continue', location: [77.5946, 12.9740] } }, { distance: 0, duration: 0, name: 'Leg2', maneuver: { type: 'arrive', location: [77.5946, 12.9890] } }] },
                                { distance: 700, duration: 60, steps: [{ distance: 700, duration: 60, name: 'Leg3 Rd', maneuver: { type: 'turn', modifier: 'right', location: [77.5946, 12.9890] } }, { distance: 0, duration: 0, name: 'Terminal', maneuver: { type: 'arrive', location: [77.5946, 12.9950] } }] }
                            ]
                        }]
                    };
                }
            };
        }
    });
    ui.ctx.window.setDestination(finalDest.lat, finalDest.lon, finalDest.name, 'End');
    ui.ctx.window.xmapsStops.add(farStop);
    ui.ctx.window.xmapsStops.add(nearStop);
    await ui.getEl('btn-dest-directions')._trigger('click');
    await ui.getEl('btn-optimize-stops')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    assert.equal(ui.ctx.window.xmapsStops.getAll()[0].name, 'Near Mid');
    assert.match(ui.getEl('route-status-text').textContent, /3 legs/i);
    assert.equal(ui.getEl('btn-start-navigation').disabled, false);

    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];
    const lm = new LocalMap({
        origin: { lat: origin.lat, lon: origin.lon },
        bounds: [12.95, 77.57, 13.01, 77.62],
        roads: [
            { id: 'r1', name: 'Sec 1', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(12.9716, 77.5946), toLocal(12.9740, 77.5946)] },
            { id: 'r2', name: 'Sec 2', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(12.9740, 77.5946), toLocal(12.9890, 77.5946)] },
            { id: 'r3', name: 'Sec 3', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(12.9890, 77.5946), toLocal(12.9950, 77.5946)] }
        ],
        pois: []
    });
    const offRes = await onlineStubRouter.routeMultiStop([origin, nearStop, farStop, finalDest], lm, { mode: 'driving', forceOffline: true, isOnline: false });
    assert.equal(offRes.success, true);
    assert.equal(offRes.source, 'offline_astar');
    assert.equal(offRes.legs.length, 3);
    assert.ok(offRes.distance_m > 2000);
});

test('multi-stop navigation prevents false stop arrival on unreliable positioning, auto-advances on GPS lock, and skips stop offline', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const ui = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    const { ctx, getEl, ttsCalls, pushStep } = ui;
    const store = new ctx.XMapsMapStore(100);
    const origin = { lat: 12.9716, lon: 77.5946 };
    const stop1 = { name: 'Bakery', lat: 12.9740, lon: 77.5946 };
    const stop2 = { name: 'Library', lat: 12.9770, lon: 77.5946 };
    const finalDest = { name: 'Station', lat: 12.9800, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_multi',
        name: 'Metro Core',
        origin,
        radiusMeters: 2500,
        bbox: [12.96, 77.58, 13.0, 77.61],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 3,
        poiCount: 0,
        data: {
            origin,
            bounds: [12.96, 77.58, 13.0, 77.61],
            roads: [
                { id: 'r1', name: 'First Ave', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(stop1.lat, stop1.lon)] },
                { id: 'r2', name: 'Second Ave', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(stop1.lat, stop1.lon), toLocal(stop2.lat, stop2.lon)] },
                { id: 'r3', name: 'Third Ave', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(stop2.lat, stop2.lon), toLocal(finalDest.lat, finalDest.lon)] }
            ],
            pois: []
        }
    }));

    await pushStep(origin.lat, origin.lon, 5, 5, 200);
    ctx.window.setDestination(finalDest.lat, finalDest.lon, finalDest.name, 'End');
    ctx.window.xmapsStops.add(stop1);
    ctx.window.xmapsStops.add(stop2);
    await getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    assert.equal(getEl('btn-nav-skip-stop').classList.contains('hidden'), false);
    assert.match(getEl('nav-stop-chip').textContent, /Stop 1\/2: Bakery/);

    await pushStep(stop1.lat, stop1.lon, 5, 95, 500);
    assert.equal(ctx.window.xmapsNavControls.getStopsState().stops[0].status, 'pending');

    await pushStep(stop1.lat, stop1.lon, 5, 5, 500);
    assert.equal(ctx.window.xmapsNavControls.getStopsState().stops[0].status, 'completed');
    assert.equal(ctx.window.xmapsNavControls.getStopsState().activeStopIdx, 1);
    assert.ok(ttsCalls.some(t => t.includes('Arrived at Bakery') && t.includes('Library')));
    assert.match(getEl('nav-stop-chip').textContent, /Stop 2\/2: Library/);

    await getEl('btn-nav-skip-stop')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(ctx.window.xmapsNavControls.getStopsState().stops[1].status, 'skipped');
    assert.equal(getEl('btn-nav-skip-stop').classList.contains('hidden'), true);
    assert.ok(ttsCalls.some(t => t.includes('Skipped Library') && t.includes('Station')));
});

test('Multi-stop PR 5: duplicate waypoint resilience, offline reroute stop preservation, and restart recovery', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946, name: 'Origin' };
    const stop1 = { lat: 12.9722, lon: 77.5946, name: 'Cafe' };
    const stop2 = { lat: 12.9750, lon: 77.5946, name: 'Museum' };
    const finalDest = { lat: 12.9780, lon: 77.5946, name: 'Terminal' };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (lat, lon) => [(lon - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (lat - origin.lat) * scale];

    const h1 = createInteractiveDomHarness({ online: false, sharedStorage, sharedIdb });
    await new Promise(r => setTimeout(r, 20));
    const store = new h1.ctx.XMapsMapStore(100);

    const router = new h1.ctx.window.NavigatorsRouter();
    const lm = new h1.ctx.window.LocalMap({
        origin,
        bounds: [12.96, 77.58, 13.0, 77.61],
        roads: [
            { id: 'r1', name: 'Oak Rd', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(stop1.lat, stop1.lon)] },
            { id: 'r_off', name: 'Bypass Rd', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(stop1.lat, stop1.lon + 0.005), toLocal(stop2.lat, stop2.lon)] },
            { id: 'r2', name: 'Elm Rd', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(stop1.lat, stop1.lon), toLocal(stop2.lat, stop2.lon)] },
            { id: 'r3', name: 'Pine Rd', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(stop2.lat, stop2.lon), toLocal(finalDest.lat, finalDest.lon)] }
        ],
        pois: []
    });
    const dupRes = await router.routeMultiStop([origin, stop1, { ...stop1 }, stop2, finalDest], lm, { forceOffline: true });
    assert.equal(dupRes.success, true);
    assert.equal(dupRes.routes[0].legs.length, 3);
    assert.equal(h1.ctx.window.NavigatorsRouter.optimizeStopOrder(origin, [{ bad: true }, stop2], finalDest).length, 1);

    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg-ms-persist',
        name: 'Central Offline',
        origin,
        radiusMeters: 2500,
        bbox: [12.96, 77.58, 13.0, 77.61],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 3,
        poiCount: 0,
        data: lm.data
    }));

    assert.equal(h1.ctx.window.xmapsStops.add({ name: 'Broken' }), false);
    for (let i = 0; i < 8; i++) {
        h1.ctx.window.xmapsStops.add({ lat: 12.972 + i * 0.001, lon: 77.5946, name: `S${i}` });
    }
    assert.equal(h1.ctx.window.xmapsStops.add({ lat: 12.999, lon: 77.5946, name: 'Overflow' }), false);
    while (h1.ctx.window.xmapsStops.getAll().length) h1.ctx.window.xmapsStops.remove(0);

    await h1.pushStep(origin.lat, origin.lon, 5, 5, 200);
    h1.ctx.window.setDestination(finalDest.lat, finalDest.lon, finalDest.name, 'End');
    h1.ctx.window.xmapsStops.add(stop1);
    h1.ctx.window.xmapsStops.add(stop2);
    await h1.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h1.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    await h1.pushStep(stop1.lat, stop1.lon, 5, 5, 5000);
    await h1.pushStep(stop1.lat, stop1.lon, 5, 5, 500);
    assert.equal(h1.ctx.window.xmapsNavControls.getStopsState().activeStopIdx, 1);
    assert.equal(h1.ctx.window.xmapsStops.getRemainingWaypoints().length, 2); // Museum + Terminal

    // Off-route triggers reroute while offline -> preserves remaining pending stop + finalDest
    await h1.pushStep(stop1.lat, stop1.lon + 0.005, 5, 5, 30000);
    await h1.pushStep(stop1.lat, stop1.lon + 0.005, 5, 5, 30500);
    await h1.pushStep(stop1.lat, stop1.lon + 0.005, 5, 5, 31000);
    await h1.pushStep(stop1.lat, stop1.lon + 0.005, 5, 5, 31500);
    await new Promise(r => setTimeout(r, 40));
    const afterReroute = h1.ctx.window.xmapsStops.getRemainingWaypoints();
    assert.equal(afterReroute.length, 2);
    assert.equal(afterReroute[0].name, 'Museum');

    // Restart app from shared storage & IndexedDB
    const h2 = createInteractiveDomHarness({ online: false, sharedStorage, sharedIdb });
    await new Promise(r => setTimeout(r, 40));
    const restored = h2.ctx.window.xmapsNavControls.getStopsState();
    assert.equal(restored.activeStopIdx, 1);
    assert.equal(restored.stops.length, 2);
    assert.equal(restored.stops[0].status, 'completed');
    assert.equal(restored.stops[1].name, 'Museum');
    assert.equal(h2.getEl('btn-nav-skip-stop').classList.contains('hidden'), false);
    assert.match(h2.getEl('nav-stop-chip').textContent, /Stop 2\/2: Museum/);
});

test('Theme PR 2: solar sunrise/sunset elevation and system appearance fallback', () => {
    const rt = loadAppRuntime();
    const { XMapsTheme } = rt.ctx.window;

    assert.equal(XMapsTheme.normalizeMode('invalid'), 'auto');
    assert.equal(XMapsTheme.normalizeMode('dark'), 'dark');
    const norm = v => JSON.parse(JSON.stringify(v));
    assert.deepEqual(norm(XMapsTheme.resolveTheme({ mode: 'light', lat: 12.97, lon: 77.59, now: new Date('2026-06-21T20:00:00Z') })), {
        mode: 'light', resolved: 'light', reason: 'manual'
    });
    assert.deepEqual(norm(XMapsTheme.resolveTheme({ mode: 'dark', lat: 12.97, lon: 77.59, now: new Date('2026-06-21T07:00:00Z') })), {
        mode: 'dark', resolved: 'dark', reason: 'manual'
    });

    const bengaluruNoon = new Date('2026-06-21T06:30:00Z');
    const bengaluruMidnight = new Date('2026-06-21T18:30:00Z');
    assert.equal(XMapsTheme.resolveTheme({ mode: 'auto', now: bengaluruNoon, lat: 12.9716, lon: 77.5946 }).resolved, 'light');
    assert.equal(XMapsTheme.resolveTheme({ mode: 'auto', now: bengaluruNoon, lat: 12.9716, lon: 77.5946 }).reason, 'solar');
    assert.equal(XMapsTheme.resolveTheme({ mode: 'auto', now: bengaluruMidnight, lat: 12.9716, lon: 77.5946 }).resolved, 'dark');

    const sysFallbackDark = XMapsTheme.resolveTheme({ mode: 'auto', lat: null, lon: null, systemPrefersDark: true });
    assert.deepEqual(norm(sysFallbackDark), { mode: 'auto', resolved: 'dark', reason: 'system' });
    const sysFallbackLight = XMapsTheme.resolveTheme({ mode: 'auto', lat: null, lon: null, systemPrefersDark: false });
    assert.deepEqual(norm(sysFallbackLight), { mode: 'auto', resolved: 'light', reason: 'system' });
});

test('Theme PR 3: settings selector, layer quick buttons, and persistence across restart', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const h1 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false, systemPrefersDark: true });
    await new Promise(r => setTimeout(r, 20));

    assert.equal(h1.getEl('setting-theme').value, 'auto');
    assert.equal(h1.getEl('theme-opt-auto').classList.contains('active'), true);

    await h1.getEl('theme-opt-dark')._trigger('click');
    assert.equal(h1.ctx.window.xmapsTheme.getState().mode, 'dark');
    assert.equal(h1.ctx.window.xmapsTheme.getState().resolved, 'dark');
    assert.equal(h1.ctx.document.documentElement.dataset.theme, 'dark');
    assert.equal(h1.getEl('setting-theme').value, 'dark');

    h1.getEl('setting-theme').value = 'light';
    await h1.getEl('setting-theme')._trigger('change', { target: h1.getEl('setting-theme') });
    assert.equal(h1.ctx.window.xmapsTheme.getState().mode, 'light');
    assert.equal(h1.ctx.document.documentElement.dataset.theme, 'light');
    assert.equal(h1.getEl('theme-opt-light').classList.contains('active'), true);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h2.ctx.window.xmapsTheme.getState().mode, 'light');
    assert.equal(h2.ctx.document.documentElement.dataset.theme, 'light');

    sharedStorage.set('xmaps_prefs', JSON.stringify({ themeMode: 'invalid-mode' }));
    const h3 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h3.ctx.window.xmapsTheme.getState().mode, 'auto');
});

test('Theme PR 5: offline zero-network switch, zero map reinit during active nav, live system fallback, and polar edge cases', async () => {
    const rt = loadAppRuntime();
    const { XMapsTheme } = rt.ctx.window;
    assert.equal(XMapsTheme.resolveTheme({ mode: 'auto', now: new Date('2026-06-21T23:00:00Z'), lat: 78.22, lon: 15.65 }).resolved, 'light');
    assert.equal(XMapsTheme.resolveTheme({ mode: 'auto', now: new Date('2026-12-21T12:00:00Z'), lat: 78.22, lon: 15.65 }).resolved, 'dark');

    let fetchCount = 0;
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { name: 'Library', lat: 12.9760, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({
        sharedStorage,
        sharedIdb,
        online: false,
        systemPrefersDark: false,
        fetchImpl: async () => {
            fetchCount++;
            throw new Error('network should not be called');
        }
    });
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore(100);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg-theme',
        name: 'Metro Core',
        origin,
        radiusMeters: 2500,
        bbox: [12.96, 77.58, 13.0, 77.61],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 1,
        poiCount: 0,
        data: {
            origin,
            bounds: [12.96, 77.58, 13.0, 77.61],
            roads: [{ id: 'r1', name: 'Main Ave', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(dest.lat, dest.lon)] }],
            pois: []
        }
    }));

    assert.equal(h.ctx.window.xmapsTheme.getState().reason, 'system');
    assert.equal(h.ctx.window.xmapsTheme.getState().resolved, 'light');
    h.triggerSystemDark(true);
    assert.equal(h.ctx.window.xmapsTheme.getState().resolved, 'dark');
    assert.equal(h.systemUiCalls[h.systemUiCalls.length - 1], true);

    await h.pushStep(origin.lat, origin.lon, 5, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'Center');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), false);
    const maneuverBefore = h.getEl('nav-maneuver-text').textContent;
    assert.equal(h.getMapInitCount(), 1);
    const fetchesBeforeTheme = fetchCount;

    await h.getEl('theme-opt-dark')._trigger('click');
    assert.equal(h.ctx.document.documentElement.dataset.theme, 'dark');
    assert.ok(h.polylineStyles.includes('#8AB4F8'));
    await h.getEl('theme-opt-light')._trigger('click');
    assert.equal(h.ctx.document.documentElement.dataset.theme, 'light');
    assert.ok(h.polylineStyles.includes('#1A73E8'));
    assert.equal(h.getMapInitCount(), 1);
    assert.equal(fetchCount, fetchesBeforeTheme);
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), false);
    assert.equal(h.getEl('nav-maneuver-text').textContent, maneuverBefore);
});

test('Route Prefs PR 1: preference validation, persistence, and summary formatting', () => {
    const rt = loadAppRuntime();
    const { XMapsRoutePrefs } = rt.ctx.window;
    const norm = v => JSON.parse(JSON.stringify(v));

    assert.deepEqual(norm(XMapsRoutePrefs.normalize(null)), {
        preference: 'fastest',
        avoidTolls: false,
        avoidHighways: false,
        avoidFerries: false,
        avoidMode: 'strict'
    });
    assert.deepEqual(norm(XMapsRoutePrefs.normalize({
        preference: 'invalid',
        avoidTolls: 1,
        avoidHighways: 'yes',
        avoidFerries: 0,
        avoidMode: 'penalty'
    })), {
        preference: 'fastest',
        avoidTolls: true,
        avoidHighways: true,
        avoidFerries: false,
        avoidMode: 'penalty'
    });

    rt.ctx.window.localStorage.setItem('xmaps_prefs', JSON.stringify({ units: 'imperial', themeMode: 'dark' }));
    XMapsRoutePrefs.save({ preference: 'shortest', avoidTolls: true, avoidFerries: true, avoidMode: 'strict' }, rt.ctx.window.localStorage);
    const raw = JSON.parse(rt.ctx.window.localStorage.getItem('xmaps_prefs'));
    assert.equal(raw.units, 'imperial');
    assert.equal(raw.themeMode, 'dark');
    assert.deepEqual(norm(XMapsRoutePrefs.load(rt.ctx.window.localStorage)), {
        preference: 'shortest',
        avoidTolls: true,
        avoidHighways: false,
        avoidFerries: true,
        avoidMode: 'strict'
    });
    assert.equal(XMapsRoutePrefs.hasAvoidance(raw.routePrefs), true);
    assert.equal(XMapsRoutePrefs.describeSummary(raw.routePrefs), 'Shortest · avoid tolls, ferries');
});

test('Route Prefs PR 2: online alternatives, shortest sorting, supported OSRM exclude, and fallback warning', async () => {
    const urls = [];
    const rt = loadAppRuntime({
        fetchImpl: async (url) => {
            const u = String(url);
            urls.push(u);
            if (u.includes('exclude=toll,motorway')) {
                return {
                    ok: false,
                    status: 400,
                    async json() { return { code: 'InvalidOptions' }; }
                };
            }
            return {
                ok: true,
                async json() {
                    return {
                        code: 'Ok',
                        routes: [
                            {
                                distance: 5000,
                                duration: 300,
                                geometry: { coordinates: [[77.59, 12.97], [77.60, 12.98], [77.61, 12.99]] },
                                legs: [{ steps: [{ distance: 5000, duration: 300, name: 'Expressway', maneuver: { type: 'depart', location: [77.59, 12.97] } }, { distance: 0, duration: 0, name: 'End', maneuver: { type: 'arrive', location: [77.61, 12.99] } }] }]
                            },
                            {
                                distance: 3800,
                                duration: 360,
                                geometry: { coordinates: [[77.59, 12.97], [77.595, 12.98], [77.61, 12.99]] },
                                legs: [{ steps: [{ distance: 3800, duration: 360, name: 'Market Street', maneuver: { type: 'depart', location: [77.59, 12.97] } }, { distance: 0, duration: 0, name: 'End', maneuver: { type: 'arrive', location: [77.61, 12.99] } }] }]
                            }
                        ]
                    };
                }
            };
        }
    });

    const router = new rt.ctx.window.NavigatorsRouter();
    const shortRes = await router.route(12.97, 77.59, 12.99, 77.61, null, {
        isOnline: true,
        mode: 'driving',
        routePrefs: { preference: 'shortest' }
    });
    assert.equal(shortRes.success, true);
    assert.equal(shortRes.routes.length, 2);
    assert.equal(shortRes.routes[0].distance_m, 3800);
    assert.match(shortRes.routes[0].viaSummary, /Market Street/);
    assert.match(shortRes.routes[1].viaSummary, /Expressway/);

    const fallbackRes = await router.route(12.97, 77.59, 12.99, 77.61, null, {
        isOnline: true,
        mode: 'driving',
        routePrefs: { preference: 'fastest', avoidTolls: true, avoidHighways: true, avoidMode: 'penalty' }
    });
    assert.equal(fallbackRes.success, true);
    assert.equal(fallbackRes.routes[0].distance_m, 5000);
    assert.equal(fallbackRes.routes[0].excludeApplied, false);
    assert.ok(fallbackRes.warnings.some(w => /cannot be guaranteed/i.test(w)));
    assert.ok(urls.some(u => u.includes('exclude=toll,motorway')));
    const beforeStrict = urls.length;
    const strictRes = await router.route(12.97, 77.59, 12.99, 77.61, null, {
        isOnline: true, mode: 'driving',
        routePrefs: { avoidTolls: true, avoidHighways: true, avoidMode: 'strict' }
    });
    assert.equal(strictRes.success, false);
    assert.match(strictRes.error, /strict avoidance/i);
    assert.equal(urls.length, beforeStrict + 1);
});

test('Route Prefs PR 3: offline A* fastest vs shortest, strict avoidance, alternatives, and missing toll warning', async () => {
    const rt = loadAppRuntime();
    const { NavigatorsRouter, LocalMap } = rt.ctx.window;
    const origin = { lat: 12.9716, lon: 77.5946 };
    const midFast = { lat: 12.9760, lon: 77.6060 };
    const midShort = { lat: 12.9755, lon: 77.5960 };
    const dest = { lat: 12.9800, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const lm = new LocalMap({
        origin,
        bounds: [12.95, 77.57, 13.0, 77.63],
        roads: [
            { id: 'h1', name: 'Ring Expressway', highway: 'motorway', speed_limit: 100, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(midFast.lat, midFast.lon), toLocal(dest.lat, dest.lon)] },
            { id: 'l1', name: 'Town Street', highway: 'residential', speed_limit: 20, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(midShort.lat, midShort.lon), toLocal(dest.lat, dest.lon)] }
        ],
        pois: []
    });

    const router = new NavigatorsRouter();
    const fastRes = await router.route(origin.lat, origin.lon, dest.lat, dest.lon, lm, {
        forceOffline: true,
        isOnline: false,
        mode: 'driving',
        routePrefs: { preference: 'fastest' }
    });
    assert.equal(fastRes.success, true);
    assert.match(fastRes.viaSummary, /Ring Expressway/);
    assert.equal(fastRes.routes.length, 2);
    assert.match(fastRes.routes[1].viaSummary, /Town Street/);

    const shortRes = await router.route(origin.lat, origin.lon, dest.lat, dest.lon, lm, {
        forceOffline: true,
        isOnline: false,
        mode: 'driving',
        routePrefs: { preference: 'shortest' }
    });
    assert.equal(shortRes.success, true);
    assert.match(shortRes.viaSummary, /Town Street/);
    assert.ok(shortRes.distance_m < fastRes.distance_m);

    const noHwyRes = await router.route(origin.lat, origin.lon, dest.lat, dest.lon, lm, {
        forceOffline: true,
        isOnline: false,
        mode: 'driving',
        routePrefs: { preference: 'fastest', avoidHighways: true, avoidTolls: true, avoidMode: 'strict' }
    });
    assert.equal(noHwyRes.success, true);
    assert.match(noHwyRes.viaSummary, /Town Street/);
    assert.equal(noHwyRes.routes.length, 1);
    assert.ok(noHwyRes.warnings.some(w => /Toll metadata unavailable/i.test(w)));

    const ferryOnly = new LocalMap({
        origin,
        bounds: [12.95, 77.57, 13.0, 77.63],
        roads: [
            { id: 'f1', name: 'River Ferry', highway: 'primary', ferry: true, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(dest.lat, dest.lon)] }
        ],
        pois: []
    });
    const strictBlocked = await router.route(origin.lat, origin.lon, dest.lat, dest.lon, ferryOnly, {
        forceOffline: true,
        isOnline: false,
        mode: 'driving',
        routePrefs: { avoidFerries: true, avoidMode: 'strict' }
    });
    assert.equal(strictBlocked.success, false);
    assert.match(strictBlocked.error, /avoid/i);

    const penaltyFallback = await router.route(origin.lat, origin.lon, dest.lat, dest.lon, ferryOnly, {
        forceOffline: true,
        isOnline: false,
        mode: 'driving',
        routePrefs: { avoidFerries: true, avoidMode: 'penalty' }
    });
    assert.equal(penaltyFallback.success, true);
    assert.ok(penaltyFallback.warnings.some(w => /penalized fallback/i.test(w)));
});

test('Route Prefs PR 4: route UI chips, map-polyline alternative selection, and warning indicator', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const midFast = { lat: 12.9760, lon: 77.6060 };
    const midShort = { lat: 12.9755, lon: 77.5960 };
    const dest = { name: 'Library', lat: 12.9800, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    h.getEl('offline-confirm-bar').classList.add('hidden');
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore(100);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg-rp4',
        name: 'Metro Core',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 2,
        poiCount: 0,
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                { id: 'h1', name: 'Ring Expressway', highway: 'motorway', speed_limit: 100, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(midFast.lat, midFast.lon), toLocal(dest.lat, dest.lon)] },
                { id: 'l1', name: 'Town Street', highway: 'residential', speed_limit: 20, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(midShort.lat, midShort.lon), toLocal(dest.lat, dest.lon)] }
            ],
            pois: []
        }
    }));

    await h.pushStep(origin.lat, origin.lon, 5, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'Center');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    assert.equal(h.getEl('route-alternatives-list').children.length, 2);
    assert.match(h.getEl('route-status-text').textContent, /2 options/);
    const altCards = h.getEl('route-alternatives-list').children;
    assert.match(altCards[0].innerHTML, /Ring Expressway/);
    assert.match(altCards[1].innerHTML, /Town Street/);

    const latestTwoLines = h.polylineObjects.slice(-2);
    await latestTwoLines[1]._trigger('click');
    assert.match(h.getEl('route-alternatives-list').children[1].className, /\bselected\b/);

    await h.getEl('pref-shortest')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h.getEl('pref-shortest').classList.contains('active'), true);
    assert.match(h.getEl('route-alternatives-list').children[0].innerHTML, /Town Street/);

    await h.getEl('pref-avoid-tolls')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h.getEl('route-pref-warning').classList.contains('hidden'), false);
    assert.match(h.getEl('route-pref-warning').textContent, /Toll metadata unavailable/i);
});

test('Route Prefs PR 5: multi-stop offline avoidance reroute, walking toggle, and restart persistence', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const stop1 = { name: 'Cafe', lat: 12.9722, lon: 77.5946 };
    const dest = { name: 'Station', lat: 12.9770, lon: 77.5946 };
    const midOff = { lat: 12.9722, lon: 77.5996 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h1 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    const store = new h1.ctx.XMapsMapStore(100);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg-rp5',
        name: 'Metro Core',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 4,
        poiCount: 0,
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                { id: 'r1', name: 'Local One', highway: 'residential', toll: 'no', speed_limit: 25, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(stop1.lat, stop1.lon)] },
                { id: 'r2', name: 'Express Link', highway: 'motorway', toll: 'yes', speed_limit: 100, one_way: false, points: [toLocal(stop1.lat, stop1.lon), toLocal(12.9746, 77.5975), toLocal(dest.lat, dest.lon)] },
                { id: 'r3', name: 'Green St', highway: 'secondary', toll: 'no', speed_limit: 35, one_way: false, points: [toLocal(stop1.lat, stop1.lon), toLocal(12.9746, 77.5930), toLocal(dest.lat, dest.lon)] },
                { id: 'r4', name: 'Detour St', highway: 'residential', toll: 'no', speed_limit: 30, one_way: false, points: [toLocal(midOff.lat, midOff.lon), toLocal(12.9746, 77.5930)] }
            ],
            pois: []
        }
    }));

    await h1.pushStep(origin.lat, origin.lon, 5, 5, 200);
    h1.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'End');
    h1.ctx.window.xmapsStops.add(stop1);
    await h1.getEl('btn-dest-directions')._trigger('click');
    await h1.getEl('pref-shortest')._trigger('click');
    await h1.getEl('pref-avoid-highways')._trigger('click');
    await h1.getEl('pref-avoid-tolls')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    await h1.getEl('mode-walk-btn')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h1.getEl('pref-avoid-highways').disabled, true);
    assert.equal(h1.getEl('pref-avoid-tolls').disabled, true);
    await h1.getEl('mode-drive-btn')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h1.getEl('pref-avoid-highways').disabled, false);
    assert.match(h1.getEl('route-alternatives-list').children[0].innerHTML, /Green St/);

    await h1.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    await h1.pushStep(midOff.lat, midOff.lon, 5, 5, 30000);
    await h1.pushStep(midOff.lat, midOff.lon, 5, 5, 30500);
    await h1.pushStep(midOff.lat, midOff.lon, 5, 5, 31000);
    await h1.pushStep(midOff.lat, midOff.lon, 5, 5, 31500);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h1.ctx.window.xmapsStops.getRemainingWaypoints().length, 2);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 40));
    const prefs2 = h2.ctx.window.xmapsRoutePrefs.get();
    assert.equal(prefs2.preference, 'shortest');
    assert.equal(prefs2.avoidHighways, true);
    assert.equal(prefs2.avoidTolls, true);
    assert.equal(h2.getEl('pref-shortest').classList.contains('active'), true);
    assert.equal(h2.getEl('pref-avoid-highways').classList.contains('active'), true);
});

test('Speed Limit PR 1: OSM maxspeed parsing (km/h, mph, directional, conditional, missing) and Overpass separation', async () => {
    const rt = loadAppRuntime();
    const { XMapsSpeedLimit, XMapsMapStore } = rt.ctx.window;

    assert.equal(XMapsSpeedLimit.parseMaxspeed('50').valueKmh, 50);
    assert.equal(XMapsSpeedLimit.parseMaxspeed('60 km/h').displayValue, 60);
    assert.equal(XMapsSpeedLimit.parseMaxspeed('60 kph').displayUnit, 'km/h');
    const mph = XMapsSpeedLimit.parseMaxspeed('30 mph');
    assert.equal(mph.valid, true);
    assert.equal(mph.displayValue, 30);
    assert.equal(mph.displayUnit, 'mph');
    assert.ok(Math.abs(mph.valueKmh - 48.28) < 0.05);

    assert.equal(XMapsSpeedLimit.parseMaxspeed('').valid, false);
    assert.equal(XMapsSpeedLimit.parseMaxspeed('none').valid, false);
    assert.equal(XMapsSpeedLimit.parseMaxspeed('signals').valid, false);
    assert.equal(XMapsSpeedLimit.parseMaxspeed('40 @ (07:00-19:00)').valid, false);
    assert.equal(XMapsSpeedLimit.parseMaxspeed('40 @ (07:00-19:00)').reason, 'conditional');

    const dirMeta = XMapsSpeedLimit.parseRoadSpeedMetadata({
        'maxspeed:forward': '70',
        'maxspeed:backward': '30 mph'
    });
    assert.equal(dirMeta.legalLimit, null);
    assert.equal(dirMeta.legalForward.valueKmh, 70);
    assert.equal(dirMeta.legalBackward.displayUnit, 'mph');

    const condMeta = XMapsSpeedLimit.parseRoadSpeedMetadata({
        'maxspeed:conditional': '30 @ (Mo-Fr 07:00-16:00)'
    });
    assert.equal(condMeta.legalLimit, null);
    assert.equal(condMeta.hasConditionalOnly, true);
    const conditionalOverride = XMapsSpeedLimit.parseRoadSpeedMetadata({ maxspeed: '50', 'maxspeed:forward:conditional': '30 @ (Mo-Fr 07:00-16:00)' });
    assert.equal(conditionalOverride.hasConditional, true);
    assert.equal(XMapsSpeedLimit.resolveSegmentLimit({ legal_speed_limit: conditionalOverride.legalLimit, maxspeed_conditional_present: conditionalOverride.hasConditional }, 1), null);
    assert.equal(XMapsSpeedLimit.resolveSegmentLimit({ legal_speed_limit: conditionalOverride.legalLimit, maxspeed_forward: dirMeta.legalForward }, 0), null);

    const store = new XMapsMapStore(1024 * 1024);
    rt.ctx.fetch = async () => ({
        ok: true,
        async json() {
            return {
                elements: [
                    { type: 'way', id: 1, tags: { name: 'Unlabelled Way', highway: 'residential' }, geometry: [{ lat: 12.97, lon: 77.59 }, { lat: 12.98, lon: 77.59 }] },
                    { type: 'way', id: 2, tags: { name: 'Signed Ave', highway: 'primary', maxspeed: '30 mph' }, geometry: [{ lat: 12.97, lon: 77.59 }, { lat: 12.98, lon: 77.59 }] }
                ]
            };
        }
    });
    const saved = await store.downloadRegion({ id: 'reg-sl1', name: 'Test', lat: 12.975, lon: 77.59, radiusMeters: 1000 });
    assert.equal(saved.data.roads[0].legal_speed_limit, null);
    assert.equal(saved.data.roads[0].speed_limit, 50);
    assert.equal(saved.data.roads[1].legal_speed_limit.displayValue, 30);
    assert.equal(saved.data.roads[1].legal_speed_limit.displayUnit, 'mph');
});

test('Speed Limit PR 2: confidence-aware resolution, directional headings, unreliable suppression, and pedestrian exclusion', () => {
    const rt = loadAppRuntime();
    const { RoadNetwork, GeometricMapMatcher, XMapsSpeedLimit } = rt.ctx.window;

    const net = new RoadNetwork();
    const metaDir = XMapsSpeedLimit.parseRoadSpeedMetadata({ 'maxspeed:forward': '80', 'maxspeed:backward': '35 mph' });
    net.addRoad([[0, 0], [0, 200]], 'dir_rd', 'Split Ave', 80, false, {
        maxspeed_forward: metaDir.legalForward,
        maxspeed_backward: metaDir.legalBackward,
        legal_speed_limit: metaDir.legalLimit
    });
    net.addRoad([[300, 0], [300, 200]], 'unlabelled', 'County Track', 50, false, {
        legal_speed_limit: null
    });
    net.buildSpatialHash();

    const matcher = new GeometricMapMatcher(net, 30);
    const northMatch = matcher.match([2, 100], 0);
    assert.ok(northMatch.confidence > 0.8);
    assert.equal(XMapsSpeedLimit.resolveSegmentLimit(northMatch.matched_segment, northMatch.travel_dot).valueKmh, 80);

    const southMatch = matcher.match([2, 100], Math.PI);
    const southLimit = XMapsSpeedLimit.resolveSegmentLimit(southMatch.matched_segment, southMatch.travel_dot);
    assert.equal(southLimit.displayValue, 35);
    assert.equal(southLimit.displayUnit, 'mph');

    const unlabelledMatch = matcher.match([301, 100], 0);
    assert.equal(XMapsSpeedLimit.resolveSegmentLimit(unlabelledMatch.matched_segment, unlabelledMatch.travel_dot), null);

    const unreliable = XMapsSpeedLimit.resolveActiveTelemetry({
        navMode: 'driving',
        enginePayload: {
            status: 'active',
            walking: false,
            speed: 20,
            speed_confident: false,
            limit_confident: false,
            matched_legal_limit: { valid: true, valueKmh: 80, displayValue: 80, displayUnit: 'km/h' }
        }
    });
    assert.equal(unreliable.limitStatus, 'unavailable');
    assert.equal(unreliable.limitDisplayValue, '--');
    assert.equal(unreliable.speedConfident, false);

    const pedestrian = XMapsSpeedLimit.resolveActiveTelemetry({
        navMode: 'walking',
        enginePayload: { status: 'active', walking: true, speed: 1.4, limit_confident: true, matched_legal_limit: { valid: true, valueKmh: 50, displayValue: 50, displayUnit: 'km/h' } }
    });
    assert.equal(pedestrian.limitStatus, 'pedestrian');
    assert.equal(pedestrian.limitValid, false);
});

test('Speed Limit PR 3: overspeed debounce, hysteresis release, audio cooldown, nav speech guard, and mute suppression', () => {
    const rt = loadAppRuntime();
    const { XMapsSpeedLimit } = rt.ctx.window;
    const mon = new XMapsSpeedLimit.OverspeedMonitor({ debounceMs: 1500, hysteresisKmh: 2, cooldownMs: 20000, navSpeechGuardMs: 4500 });
    const prefs = { enabled: true, audioAlert: true, toleranceKmh: 5 };
    const mkTel = (speedKmh, limitKmh = 50, extra = {}) => ({
        isVehicle: true,
        speedConfident: true,
        limitValid: true,
        speedKmh,
        limitKmh,
        limitDisplayValue: String(limitKmh),
        limitDisplayUnit: 'km/h',
        roadName: 'MG Road',
        ...extra
    });

    let r = mon.evaluate({ telemetry: mkTel(58), prefs, nowMs: 1000, muted: false, distToManeuver: 400 });
    assert.equal(r.visualWarning, false);
    r = mon.evaluate({ telemetry: mkTel(58), prefs, nowMs: 2000, muted: false, distToManeuver: 400 });
    assert.equal(r.visualWarning, false);
    r = mon.evaluate({ telemetry: mkTel(58), prefs, nowMs: 2600, muted: false, distToManeuver: 400 });
    assert.equal(r.visualWarning, true);
    assert.equal(r.speakText, 'Speed limit 50 kilometers per hour');

    r = mon.evaluate({ telemetry: mkTel(54), prefs, nowMs: 3200, muted: false, distToManeuver: 400 });
    assert.equal(r.visualWarning, true);
    assert.equal(r.speakText, null);
    assert.equal(r.suppressedReason, 'cooldown');

    r = mon.evaluate({ telemetry: mkTel(52), prefs, nowMs: 4000, muted: false, distToManeuver: 400 });
    assert.equal(r.visualWarning, false);

    mon.reset();
    mon.evaluate({ telemetry: mkTel(60), prefs, nowMs: 10000, muted: true, distToManeuver: 400 });
    r = mon.evaluate({ telemetry: mkTel(60), prefs, nowMs: 12000, muted: true, distToManeuver: 400 });
    assert.equal(r.visualWarning, true);
    assert.equal(r.speakText, null);
    assert.equal(r.suppressedReason, 'muted');

    mon.reset();
    mon.evaluate({ telemetry: mkTel(60), prefs, nowMs: 20000, muted: false, distToManeuver: 100 });
    r = mon.evaluate({ telemetry: mkTel(60), prefs, nowMs: 22000, muted: false, distToManeuver: 100 });
    assert.equal(r.visualWarning, true);
    assert.equal(r.speakText, null);
    assert.equal(r.suppressedReason, 'nav_priority');

    r = mon.evaluate({ telemetry: mkTel(60, 50, { speedConfident: false }), prefs, nowMs: 23000, muted: false, distToManeuver: 400 });
    assert.equal(r.visualWarning, false);
    assert.equal(r.suppressedReason, 'ineligible');
});

test('Speed Limit PR 4: HUD speed limit sign, missing limit fallback, overspeed settings persistence', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const midSigned = { lat: 12.9722, lon: 77.5946 };
    const dest = { name: 'End', lat: 12.9745, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h1 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    const store = new h1.ctx.XMapsMapStore(100);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg-sl4',
        name: 'Metro Core',
        origin,
        radiusMeters: 2500,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 2,
        poiCount: 0,
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                {
                    id: 's1', name: 'Signed Rd', highway: 'primary', speed_limit: 40, one_way: false,
                    legal_speed_limit: h1.ctx.XMapsSpeedLimit.parseMaxspeed('40'),
                    points: [toLocal(origin.lat, origin.lon), toLocal(midSigned.lat, midSigned.lon)]
                },
                {
                    id: 'u1', name: 'Unsigned Lane', highway: 'residential', speed_limit: 50, one_way: false,
                    legal_speed_limit: null,
                    points: [toLocal(midSigned.lat, midSigned.lon), toLocal(dest.lat, dest.lon)]
                }
            ],
            pois: []
        }
    }));

    h1.getEl('setting-overspeed-tolerance').value = '10';
    await h1.getEl('setting-overspeed-tolerance')._trigger('change', { target: h1.getEl('setting-overspeed-tolerance') });
    assert.equal(h1.ctx.window.xmapsSpeedHud.getPrefs().toleranceKmh, 10);

    await h1.pushStep(origin.lat, origin.lon, 8, 5, 200);
    h1.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'End');
    await h1.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h1.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    await h1.pushStep(12.9720, 77.5946, 16, 5, 2500);
    assert.equal(h1.getEl('nav-speed-limit-val').textContent, '40');
    assert.equal(h1.getEl('nav-speed-limit-unit').textContent, 'km/h');
    assert.equal(h1.getEl('nav-speed-limit-badge').classList.contains('unavailable'), false);

    await h1.pushStep(12.9726, 77.5946, 12, 5, 5000);
    await h1.pushStep(12.9730, 77.5946, 12, 5, 3500);
    assert.equal(h1.getEl('nav-speed-limit-val').textContent, '--');
    assert.equal(h1.getEl('nav-speed-limit-badge').classList.contains('unavailable'), true);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h2.ctx.window.xmapsSpeedHud.getPrefs().toleranceKmh, 10);
});

test('Speed Limit PR 5: mph limit overspeed trigger, GNSS uncertainty suppression, and walking mode hiding', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { name: 'Depot', lat: 12.9740, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    h.getEl('offline-confirm-bar').classList.add('hidden');
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore(100);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg-sl5',
        name: 'Zone West',
        origin,
        radiusMeters: 2500,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 1,
        poiCount: 0,
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [{
                id: 'm1',
                name: 'Western Ave',
                highway: 'primary',
                speed_limit: 48.28,
                one_way: false,
                legal_speed_limit: h.ctx.XMapsSpeedLimit.parseMaxspeed('30 mph'),
                points: [toLocal(origin.lat, origin.lon), toLocal(dest.lat, dest.lon)]
            }],
            pois: []
        }
    }));

    h.ctx.window.xmapsSpeedHud.setPrefs({ enabled: true, audioAlert: true, toleranceKmh: 5 });

    await h.pushStep(origin.lat, origin.lon, 10, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'End');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    await h.pushStep(12.9720, 77.5946, 17, 5, 2500);
    assert.equal(h.getEl('nav-speed-limit-val').textContent, '30');
    assert.equal(h.getEl('nav-speed-limit-unit').textContent, 'mph');

    await new Promise(r => setTimeout(r, 1600));
    await h.pushStep(12.9722, 77.5946, 17, 5, 1600);
    assert.equal(h.getEl('nav-speed-limit-badge').classList.contains('overspeed'), true);
    assert.ok(h.ttsCalls.some(t => /Speed limit 30 miles per hour/i.test(t)));

    await h.pushStep(12.9723, 77.5946, 17, 95, 1000);
    await h.pushStep(12.9724, 77.5946, 17, 95, 4500);
    assert.equal(h.getEl('nav-speed-limit-badge').classList.contains('overspeed'), false);

    await h.getEl('btn-exit-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    await h.getEl('btn-dest-directions')._trigger('click');
    await h.getEl('mode-walk-btn')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    await h.pushStep(12.9720, 77.5946, 1.4, 5, 1000);
    assert.equal(h.getEl('nav-speed-limit-badge').classList.contains('hidden'), true);
});

test('PR1 offline storage quota persistence, comprehensive accounting, and legacy schema migration', async () => {
    const sharedStorage = new Map([
        ['xmaps_prefs', JSON.stringify({ themeMode: 'dark', overspeedToleranceKmh: 7 })]
    ]);
    const sharedIdb = createMockIndexedDb();
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb });
    const store = new h.ctx.XMapsMapStore();

    assert.equal(store.getTotalQuotaBytes(), 250 * 1024 * 1024);
    const updatedQuota = await store.setTotalQuotaBytes(500 * 1024 * 1024);
    assert.equal(updatedQuota, 500 * 1024 * 1024);
    assert.equal(store.getTotalQuotaBytes(), 500 * 1024 * 1024);
    const clampedLow = await store.setTotalQuotaBytes(1024);
    assert.equal(clampedLow, 32 * 1024 * 1024);
    const prefsAfter = JSON.parse(sharedStorage.get('xmaps_prefs'));
    assert.equal(prefsAfter.themeMode, 'dark');
    assert.equal(prefsAfter.overspeedToleranceKmh, 7);
    await store.setTotalQuotaBytes(100 * 1024 * 1024);

    await store._tx('regions', 'readwrite', s => s.put({
        id: 'legacy_v1_valid',
        name: 'Old Town',
        origin: { lat: 12.97, lon: 77.59 },
        radiusMeters: 1500,
        data: {
            origin: { lat: 12.97, lon: 77.59 },
            roads: [
                { id: 'r1', name: 'MG Road', speed_limit: 50, points: [[0, 0], [120, 0]] },
                { id: 'r2', name: 'Tag Road', maxspeed_raw: '60', speed_limit: 60, route: 'ferry', toll: 'yes', points: [[0, 0], [0, 90]] }
            ]
        }
    }));
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'legacy_v1_corrupt',
        name: 'Broken Area',
        origin: { lat: 12.98, lon: 77.60 },
        radiusMeters: 1000,
        data: { origin: { lat: 12.98, lon: 77.60 }, roads: [] }
    }));

    await store.putCorridor('corridor_main', { roads: [{ id: 'c1', points: [[0, 0], [10, 10]] }] });
    await store.saveActiveRoute({ dest: { lat: 12.975, lon: 77.595 }, coords: [[12.97, 77.59], [12.975, 77.595]] });

    const allRegions = await store.listRegions();
    assert.equal(allRegions.length, 2);
    const validOnly = await store.listRegions({ validOnly: true });
    assert.equal(validOnly.length, 1);
    assert.equal(validOnly[0].id, 'legacy_v1_valid');
    assert.equal(validOnly[0].schemaVersion, 2);
    assert.equal(validOnly[0].status, 'ready');
    assert.equal(validOnly[0].bbox.length, 4);
    assert.equal(validOnly[0].data.roads[0].legal_speed_limit, null);
    assert.equal(validOnly[0].data.roads[1].legal_speed_limit.valueKmh, 60);
    assert.equal(validOnly[0].data.roads[1].ferry, true);
    assert.equal(validOnly[0].data.roads[1].toll, 'yes');

    const corruptRec = allRegions.find(r => r.id === 'legacy_v1_corrupt');
    assert.equal(corruptRec.status, 'corrupted');
    assert.equal(corruptRec.integrityError, 'empty_roads');

    const usage = await store.getCacheUsage();
    assert.equal(usage.regionCount, 2);
    assert.equal(usage.readyRegionCount, 1);
    assert.equal(usage.corridorCount, 1);
    assert.equal(usage.routeCount, 1);
    assert.ok(usage.regionBytes > 0 && usage.corridorBytes > 0 && usage.routeBytes > 0);
    assert.equal(usage.totalBytes, usage.tileBytes + usage.regionBytes + usage.corridorBytes + usage.routeBytes);
    assert.equal(usage.totalQuotaBytes, 100 * 1024 * 1024);
    assert.equal(usage.remainingQuotaBytes, usage.totalQuotaBytes - usage.totalBytes);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb });
    const store2 = new h2.ctx.XMapsMapStore();
    assert.equal(store2.getTotalQuotaBytes(), 100 * 1024 * 1024);
    const persistedRegions = await store2.listRegions();
    assert.equal(persistedRegions.find(r => r.id === 'legacy_v1_valid').schemaVersion, 2);
});

test('PR2 download lifecycle: measurable vs indeterminate progress, cancel, retry, overlap & quota guards', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    let fetchMode = 'stream-sized';
    const sampleOverpass = JSON.stringify({
        elements: [{
            type: 'way',
            id: 101,
            tags: { name: 'Lifecycle Way', highway: 'primary', maxspeed: '50' },
            geometry: [{ lat: 12.9716, lon: 77.5946 }, { lat: 12.9736, lon: 77.5946 }]
        }]
    });

    const mockFetch = async (url, opts = {}) => {
        if (fetchMode === 'network-fail') {
            return { ok: false, status: 503 };
        }
        if (fetchMode === 'cancel-midway') {
            const bytes = new TextEncoder().encode(sampleOverpass);
            const half = Math.floor(bytes.length / 2);
            let step = 0;
            return {
                ok: true,
                headers: { get: () => String(bytes.length) },
                body: {
                    getReader: () => ({
                        cancel() {},
                        async read() {
                            if (opts.signal?.aborted) {
                                const e = new Error('aborted');
                                e.name = 'AbortError';
                                throw e;
                            }
                            if (step === 0) {
                                step++;
                                return { done: false, value: bytes.slice(0, half) };
                            }
                            await new Promise(r => setTimeout(r, 40));
                            if (opts.signal?.aborted) {
                                const e = new Error('aborted');
                                e.name = 'AbortError';
                                throw e;
                            }
                            if (step === 1) {
                                step++;
                                return { done: false, value: bytes.slice(half) };
                            }
                            return { done: true };
                        }
                    })
                }
            };
        }
        const bytes = new TextEncoder().encode(sampleOverpass);
        const includeLength = fetchMode === 'stream-sized';
        let sent = false;
        return {
            ok: true,
            headers: { get: (k) => (includeLength && k.toLowerCase() === 'content-length' ? String(bytes.length) : null) },
            body: {
                getReader: () => ({
                    cancel() {},
                    async read() {
                        if (!sent) {
                            sent = true;
                            return { done: false, value: bytes };
                        }
                        return { done: true };
                    }
                })
            }
        };
    };

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, fetchImpl: mockFetch });
    const store = new h.ctx.XMapsMapStore();

    const sizedEvents = [];
    const saved = await store.downloadRegion({
        name: 'Central Hub',
        lat: 12.9716,
        lon: 77.5946,
        radiusMeters: 1000,
        onProgress: (pct, msg, meta) => sizedEvents.push({ pct, msg, meta })
    });
    assert.equal(saved.status, 'ready');
    assert.equal(saved.schemaVersion, 2);
    assert.ok(sizedEvents.some(e => e.meta && e.meta.indeterminate === false && Number.isFinite(e.pct)));

    await assert.rejects(
        () => store.downloadRegion({ name: 'Overlap Dup', lat: 12.9720, lon: 77.5948, radiusMeters: 1000 }),
        /overlaps existing region/i
    );

    fetchMode = 'network-fail';
    await assert.rejects(
        () => store.downloadRegion({ id: saved.id, name: saved.name, lat: 12.9716, lon: 77.5946, radiusMeters: 1000 }),
        /503/
    );
    const preserved = await store.getRegion(saved.id);
    assert.equal(preserved.status, 'ready');
    assert.equal(preserved.roadCount, 1);

    await store.setTotalQuotaBytes(32 * 1024 * 1024);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_quota_filler',
        schemaVersion: 2,
        name: 'Huge Seeded Area',
        origin: { lat: 14.0, lon: 78.0 },
        radiusMeters: 2000,
        bbox: [13.98, 77.98, 14.02, 78.02],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 31 * 1024 * 1024,
        roadCount: 1,
        poiCount: 0,
        status: 'ready',
        data: { origin: { lat: 14.0, lon: 78.0 }, bounds: [13.98, 77.98, 14.02, 78.02], roads: [{ id: 'f1', name: 'F', points: [[0, 0], [10, 0]] }], pois: [] }
    }));
    await assert.rejects(
        () => store.downloadRegion({ name: 'Quota Too Big', lat: 13.5, lon: 78.0, radiusMeters: 2000 }),
        /Offline storage limit exceeded/i
    );
    await store.deleteRegion('reg_quota_filler');
    await store.setTotalQuotaBytes(100 * 1024 * 1024);

    fetchMode = 'cancel-midway';
    const cancelCtrl = new AbortController();
    const cancelPromise = store.downloadRegion({
        id: 'reg_cancel_test',
        name: 'South Zone',
        lat: 12.85,
        lon: 77.55,
        radiusMeters: 1000,
        signal: cancelCtrl.signal
    });
    setTimeout(() => store.cancelDownload('reg_cancel_test'), 10);
    await assert.rejects(() => cancelPromise);

    const allAfterCancel = await store.listRegions();
    const cancelledRec = allAfterCancel.find(r => r.id === 'reg_cancel_test');
    assert.equal(cancelledRec.status, 'cancelled');
    assert.equal((await store.listRegions({ validOnly: true })).some(r => r.id === 'reg_cancel_test'), false);

    fetchMode = 'stream-indeterminate';
    const indetEvents = [];
    const retried = await store.retryRegionDownload('reg_cancel_test', {
        onProgress: (pct, msg, meta) => indetEvents.push({ pct, msg, meta })
    });
    assert.equal(retried.status, 'ready');
    assert.ok(indetEvents.some(e => e.meta && e.meta.indeterminate === true && e.pct === null));

    const renamed = await store.renameRegion('reg_cancel_test', 'South Zone Updated');
    assert.equal(renamed.name, 'South Zone Updated');
    assert.equal((await store.getRegion('reg_cancel_test')).name, 'South Zone Updated');
});

test('PR3 offline manager UI: quota selector, map center pick, coverage toggle, rename, retry, and delete confirmation', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const sampleOverpass = JSON.stringify({
        elements: [{
            type: 'way',
            id: 505,
            tags: { name: 'UI Parkway', highway: 'primary', maxspeed: '40' },
            geometry: [{ lat: 12.91, lon: 77.61 }, { lat: 12.92, lon: 77.61 }]
        }]
    });
    const fetchImpl = async () => ({
        ok: true,
        headers: { get: () => String(Buffer.byteLength(sampleOverpass)) },
        body: {
            getReader: () => {
                let done = false;
                return {
                    cancel() {},
                    async read() {
                        if (!done) {
                            done = true;
                            return { done: false, value: new TextEncoder().encode(sampleOverpass) };
                        }
                        return { done: true };
                    }
                };
            }
        }
    });

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: true, fetchImpl });
    const store = new h.ctx.XMapsMapStore();
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'failed_reg_1',
        schemaVersion: 2,
        name: 'Failed Sector',
        origin: { lat: 12.95, lon: 77.58 },
        radiusMeters: 1000,
        bbox: [12.94, 77.57, 12.96, 77.59],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 0,
        roadCount: 0,
        poiCount: 0,
        status: 'failed',
        error: 'Timed out',
        data: null
    }));

    await h.getEl('btn-offline-shortcut')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    h.getEl('offline-quota-select').value = String(500 * 1024 * 1024);
    await h.getEl('offline-quota-select')._trigger('change', { target: h.getEl('offline-quota-select') });
    await new Promise(r => setTimeout(r, 20));
    assert.ok(h.getEl('offline-total-usage').textContent.includes('500.0 MB'));
    assert.ok(h.getEl('offline-storage-breakdown').textContent.includes('Regions:'));

    const cards = h.getEl('offline-regions-list').children;
    assert.equal(cards.length, 1);
    assert.ok(cards[0]._html.includes('Failed'));
    assert.ok(cards[0]._html.includes('Retry'));

    await cards[0].querySelector('[data-act="rename"]')._trigger('click');
    assert.equal(h.getEl('offline-rename-bar').classList.contains('hidden'), false);
    h.getEl('offline-rename-input').value = 'East Valley Retry';
    await h.getEl('btn-offline-save-rename')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.equal((await store.getRegion('failed_reg_1')).name, 'East Valley Retry');

    await h.getEl('btn-select-on-map')._trigger('click');
    assert.equal(h.getEl('offline-modal').classList.contains('hidden'), true);
    for (const fn of (h.mapHandlers.click || [])) await fn({ latlng: { lat: 12.915, lng: 77.615 } });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h.getEl('offline-modal').classList.contains('hidden'), false);
    assert.ok(h.getEl('offline-selected-center').textContent.includes('12.9150, 77.6150'));

    h.getEl('offline-region-name').value = 'South Hub';
    await h.getEl('btn-download-region')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    const cardsAfterDl = h.getEl('offline-regions-list').children;
    assert.equal(cardsAfterDl.length, 2);
    const southCard = cardsAfterDl.find(c => c.querySelector('.region-name').textContent === 'South Hub');
    assert.ok(southCard);

    await southCard.querySelector('[data-act="delete"]')._trigger('click');
    assert.equal(h.getEl('offline-confirm-bar').classList.contains('hidden'), false);
    assert.equal((await store.listRegions()).length, 2);
    await h.getEl('btn-offline-confirm-no')._trigger('click');
    assert.equal(h.getEl('offline-confirm-bar').classList.contains('hidden'), true);
    assert.equal((await store.listRegions()).length, 2);

    await southCard.querySelector('[data-act="delete"]')._trigger('click');
    await h.getEl('btn-offline-confirm-yes')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await store.listRegions()).length, 1);

    const covBtn = h.getEl('btn-toggle-coverage');
    await covBtn._trigger('click');
    assert.equal(covBtn.textContent, 'Coverage: Off');
    await covBtn._trigger('click');
    assert.equal(covBtn.textContent, 'Coverage: On');
});

test('PR4 active navigation region protection, corrupt region exclusion, and multi-region switching', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const scale = 6371000 * Math.PI / 180;
    const mkRegion = (id, name, lat0, lon0, speedKmh, status = 'ready') => {
        const toLocal = (la, lo) => [(lo - lon0) * scale * Math.cos(lat0 * Math.PI / 180), (la - lat0) * scale];
        return {
            id,
            schemaVersion: 2,
            name,
            origin: { lat: lat0, lon: lon0 },
            radiusMeters: 2000,
            bbox: [lat0 - 0.015, lon0 - 0.015, lat0 + 0.015, lon0 + 0.015],
            downloadedAt: new Date().toISOString(),
            sizeBytes: 4096,
            roadCount: 1,
            poiCount: 0,
            status,
            data: status === 'ready' ? {
                origin: { lat: lat0, lon: lon0 },
                bounds: [lat0 - 0.015, lon0 - 0.015, lat0 + 0.015, lon0 + 0.015],
                roads: [{
                    id: `${id}_rd1`,
                    name: `${name} Ave`,
                    highway: 'primary',
                    speed_limit: speedKmh,
                    one_way: false,
                    toll: 'yes',
                    ferry: false,
                    legal_speed_limit: null,
                    maxspeed_raw: String(speedKmh),
                    points: [toLocal(lat0 - 0.005, lon0), toLocal(lat0, lon0)]
                }, {
                    id: `${id}_rd2`,
                    name: `${name} Ave`,
                    highway: 'primary',
                    speed_limit: speedKmh,
                    one_way: false,
                    toll: 'yes',
                    ferry: false,
                    legal_speed_limit: null,
                    maxspeed_raw: String(speedKmh),
                    points: [toLocal(lat0, lon0), toLocal(lat0 + 0.005, lon0)]
                }],
                pois: []
            } : null
        };
    };

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    h.getEl('offline-confirm-bar').classList.add('hidden');
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();
    await store._tx('regions', 'readwrite', s => s.put(mkRegion('reg_north_bad', 'Broken North', 12.9716, 77.5946, 50, 'failed')));
    await store._tx('regions', 'readwrite', s => s.put(mkRegion('reg_south', 'Zone A', 12.9716, 77.5946, 40, 'ready')));
    await store._tx('regions', 'readwrite', s => s.put(mkRegion('reg_north', 'Zone B', 13.0200, 77.5946, 60, 'ready')));

    await h.pushStep(12.9716, 77.5946, 8, 5, 200);
    await new Promise(r => setTimeout(r, 25));

    h.ctx.window.setDestination(12.9750, 77.5946, 'Zone A End', 'Local');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    await h.getEl('btn-offline-shortcut')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    const cardsInNav = h.getEl('offline-regions-list').children;
    const zoneACard = cardsInNav.find(c => c.querySelector('.region-name').textContent === 'Zone A');
    assert.ok(zoneACard._html.includes('In Use'));
    await zoneACard.querySelector('[data-act="delete"]')._trigger('click');
    assert.equal(h.getEl('offline-confirm-bar').classList.contains('hidden'), true);
    assert.ok((await store.listRegions()).some(r => r.id === 'reg_south'));

    await h.pushStep(13.0200, 77.5946, 10, 5, 2000);
    await new Promise(r => setTimeout(r, 30));

    await h.getEl('btn-exit-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    await h.getEl('btn-offline-shortcut')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    const cardsAfterExit = h.getEl('offline-regions-list').children;
    const zoneAAfter = cardsAfterExit.find(c => c.querySelector('.region-name').textContent === 'Zone A');
    assert.ok(zoneAAfter._html.includes('Ready'));
    await zoneAAfter.querySelector('[data-act="delete"]')._trigger('click');
    assert.equal(h.getEl('offline-confirm-bar').classList.contains('hidden'), false);
    await h.getEl('btn-offline-confirm-yes')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await store.listRegions()).some(r => r.id === 'reg_south'), false);
});

test('PR5 offline regression: restart persistence, tile clear confirm, corrupted search exclusion, and outage protection', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const scale = 6371000 * Math.PI / 180;
    const origin = { lat: 12.9716, lon: 77.5946 };
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h1 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    const store1 = new h1.ctx.XMapsMapStore();
    await store1.putTile('16/100/200', new h1.ctx.Blob(['tiledata']));
    await store1._tx('regions', 'readwrite', s => s.put({
        id: 'reg_valid_1',
        schemaVersion: 2,
        name: 'Downtown Core',
        origin,
        radiusMeters: 2000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 3072,
        roadCount: 2,
        poiCount: 1,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                {
                    id: 'd1', name: 'Liberty Way', highway: 'primary', speed_limit: 50, one_way: false,
                    legal_speed_limit: h1.ctx.XMapsSpeedLimit.parseMaxspeed('50'),
                    points: [toLocal(12.9716, 77.5946), toLocal(12.9730, 77.5946)]
                },
                {
                    id: 'd2', name: 'Freedom St', highway: 'primary', speed_limit: 50, one_way: false,
                    legal_speed_limit: h1.ctx.XMapsSpeedLimit.parseMaxspeed('50'),
                    points: [toLocal(12.9730, 77.5946), toLocal(12.9750, 77.5946)]
                }
            ],
            pois: [{ id: 'p1', name: 'SafeClinic', category: 'hospital', lat: 12.974, lon: 77.595 }]
        }
    }));
    await store1._tx('regions', 'readwrite', s => s.put({
        id: 'reg_corrupt_1',
        name: 'Corrupt Clinic Zone',
        origin: { lat: 12.9716, lon: 77.5946 },
        radiusMeters: 1000,
        bbox: [12.96, 77.58, 12.98, 77.60],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 512,
        status: 'corrupted',
        data: { origin, bounds: [12.96, 77.58, 12.98, 77.60], roads: [], pois: [{ id: 'pbad', name: 'BadPOI', category: 'fuel', lat: 12.972, lon: 77.595 }] }
    }));

    await h1.getEl('btn-offline-shortcut')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    h1.getEl('offline-quota-select').value = String(500 * 1024 * 1024);
    await h1.getEl('offline-quota-select')._trigger('change', { target: h1.getEl('offline-quota-select') });
    await h1.getEl('btn-clear-tile-cache')._trigger('click');
    assert.equal(h1.getEl('offline-confirm-bar').classList.contains('hidden'), false);
    assert.equal((await store1.getCacheUsage()).tileCount, 1);
    await h1.getEl('btn-offline-confirm-yes')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await store1.getCacheUsage()).tileCount, 0);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 30));
    const store2 = new h2.ctx.XMapsMapStore();
    assert.equal(store2.getTotalQuotaBytes(), 500 * 1024 * 1024);

    h2.getEl('search-input').value = 'BadPOI';
    await h2.getEl('search-input')._trigger('input', { target: h2.getEl('search-input') });
    await new Promise(r => setTimeout(r, 320));
    assert.equal(h2.getEl('search-results-list').children.some(c => c.querySelector('.result-title').textContent.includes('BadPOI')), false);

    h2.getEl('search-input').value = 'SafeClinic';
    await h2.getEl('search-input')._trigger('input', { target: h2.getEl('search-input') });
    await new Promise(r => setTimeout(r, 320));
    assert.ok(h2.getEl('search-results-list').children.some(c => c.querySelector('.result-title').textContent.includes('SafeClinic')));

    await h2.pushStep(12.9716, 77.5946, 10, 5, 200);
    h2.ctx.window.setDestination(12.9750, 77.5946, 'End Point', 'Offline');
    await h2.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h2.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    await h2.pushStep(12.9720, 77.5946, 0, null, 2000);

    await h2.getEl('btn-offline-shortcut')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    const downtownCard = h2.getEl('offline-regions-list').children.find(c => c.querySelector('.region-name').textContent === 'Downtown Core');
    assert.ok(downtownCard._html.includes('In Use'));

    await h2.getEl('btn-exit-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    await h2.getEl('btn-offline-shortcut')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    const afterExitCard = h2.getEl('offline-regions-list').children.find(c => c.querySelector('.region-name').textContent === 'Downtown Core');
    assert.ok(afterExitCard._html.includes('Ready'));
});

test('Perf Stage 5: adaptive GNSS/ONNX gating, batched vector polyline, and dirty-checked DOM writes', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const scale = 6371000 * Math.PI / 180;
    const origin = { lat: 12.9716, lon: 77.5946 };
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];
    const roads = [];
    for (let i = 0; i < 25; i++) {
        roads.push({
            id: `perf_r_${i}`, name: `Perf Rd ${i}`, highway: 'residential', speed_limit: 40, one_way: false,
            points: [toLocal(12.9716 + i * 0.0001, 77.5946), toLocal(12.9716 + i * 0.0001, 77.5956)]
        });
    }

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    ['layers-sheet', 'offline-confirm-bar', 'offline-rename-bar', 'saved-rename-bar', 'trips-confirm-bar', 'trips-modal', 'voice-confirm-bar', 'voice-modal', 'offline-modal', 'saved-modal', 'search-modal', 'settings-modal']
        .forEach(id => h.getEl(id).classList.add('hidden'));
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_perf',
        schemaVersion: 2,
        name: 'Perf Grid',
        origin,
        radiusMeters: 2000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 4096,
        roadCount: roads.length,
        poiCount: 0,
        status: 'ready',
        data: { origin, bounds: [12.95, 77.57, 13.0, 77.63], roads, pois: [] }
    }));

    const beforePolyCount = h.polylineObjects.length;
    h.ctx.localStorage.setItem('xmaps_test_check', '1');
    await h.pushStep(origin.lat, origin.lon, 8, 5, 200);
    await new Promise(r => setTimeout(r, 25));
    const addedPolys = h.polylineObjects.length - beforePolyCount;
    assert.ok(addedPolys <= 1, `Expected batched multi-polyline (<=1), got ${addedPolys} for ${roads.length} roads`);

    let sessionRuns = 0;
    let fakeNow = 100;
    const engine = new h.ctx.XMapsNavEngine({});
    engine.modelContract = {
        window_size: 20, sample_rate_hz: 10,
        mean: [0, 0, 0, 0, 0, 0], std: [1, 1, 1, 1, 1, 1], output_order: ['north', 'east']
    };
    engine.windowSize = 20;
    engine._onnxInputBuffer = new Float32Array(20 * 6);
    engine.session = {
        inputNames: ['input'],
        outputNames: ['vel'],
        async run() {
            sessionRuns++;
            return { vel: { data: new Float32Array([8.0, 6.0]), dispose() {} } };
        }
    };
    h.ctx.performance.now = () => fakeNow;
    await engine.start('vehicle');
    for (let i = 0; i < 20; i++) {
        fakeNow += 100;
        engine.ingestGnssFix({ lat: 12.9716 + i * 0.0001, lon: 77.5946, accuracy: 5, speed: 10, speedKnown: true, bearing: 0, bearingKnown: true });
        engine.ingestImuSample({ ax: 0.2, ay: 0.1, az: 9.81, gx: 0.01, gy: 0.01, gz: 0.02, hasAccel: true, hasGyro: true });
        await engine.runInferenceLoop();
    }
    const exploreRuns = sessionRuns;
    assert.equal(exploreRuns, 0, 'Healthy-GNSS explore must skip unnecessary ONNX calls');

    engine.setPowerProfile('nav');
    for (let i = 0; i < 20; i++) {
        fakeNow += 100;
        engine.ingestGnssFix({ lat: 12.9736 + i * 0.0001, lon: 77.5946, accuracy: 5, speed: 10, speedKnown: true, bearing: 0, bearingKnown: true });
        engine.ingestImuSample({ ax: 0.2, ay: 0.1, az: 9.81, gx: 0.01, gy: 0.01, gz: 0.02, hasAccel: true, hasGyro: true });
        await engine.runInferenceLoop();
    }
    const navHealthyRuns = sessionRuns - exploreRuns;
    assert.ok(navHealthyRuns <= 3, `Healthy-GNSS nav should warm-up throttle (<=3/20 ticks), got ${navHealthyRuns}`);

    const beforeOutageRuns = sessionRuns;
    engine.setGnssOutage(true);
    for (let i = 0; i < 10; i++) {
        fakeNow += 100;
        engine.ingestImuSample({ ax: 0.3, ay: 0.2, az: 9.81, gx: 0.02, gy: 0.01, gz: 0.04, hasAccel: true, hasGyro: true });
        await engine.runInferenceLoop();
    }
    const outageRuns = sessionRuns - beforeOutageRuns;
    assert.equal(outageRuns, 10, 'GNSS outage must run full 10Hz ONNX dead reckoning');
    await engine.stop();
});

test('QA fixes: back handler dismisses overlays cleanly and destination sheet hides FABs', async () => {
    const h = createInteractiveDomHarness({ online: true });
    await new Promise(r => setTimeout(r, 30));
    h.getEl('layers-sheet').classList.add('hidden');
    h.getEl('offline-confirm-bar').classList.add('hidden');
    h.getEl('offline-rename-bar').classList.add('hidden');
    h.getEl('saved-rename-bar').classList.add('hidden');
    h.getEl('trips-confirm-bar').classList.add('hidden');
    h.getEl('trips-modal').classList.add('hidden');
    h.getEl('voice-confirm-bar').classList.add('hidden');
    h.getEl('voice-modal').classList.add('hidden');
    h.getEl('offline-modal').classList.add('hidden');
    h.getEl('saved-modal').classList.add('hidden');
    h.getEl('search-modal').classList.add('hidden');
    h.getEl('settings-modal').classList.add('hidden');

    assert.equal(h.ctx.window.__xmapsHandleBack(), false);

    await h.getEl('btn-offline-shortcut')._trigger('click');
    assert.equal(h.getEl('offline-modal').classList.contains('hidden'), false);
    assert.equal(h.ctx.window.__xmapsHandleBack(), true);
    assert.equal(h.getEl('offline-modal').classList.contains('hidden'), true);

    h.ctx.window.setDestination(12.9716, 77.5946, 'QA Pin', 'Test');
    assert.equal(h.getEl('bottom-fabs').classList.contains('hidden'), true);
    assert.equal(h.ctx.window.__xmapsHandleBack(), true);
    assert.equal(h.getEl('destination-sheet').classList.contains('hidden'), true);
});

test('Trips PR1: trip history model, GNSS/DR metrics, analytics periods, retention pruning, and settings persistence', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb });
    const store = new h.ctx.XMapsMapStore();
    const th = h.ctx.XMapsTripHistory;

    assert.deepEqual({ ...store.getTripSettings() }, { recordingEnabled: true, retentionDays: 90 });
    store.setTripSettings({ recordingEnabled: false, retentionDays: 30 });
    assert.deepEqual({ ...store.getTripSettings() }, { recordingEnabled: false, retentionDays: 30 });

    const nowMs = Date.now();
    await store.saveTrip({
        id: 'trip_today',
        startedAt: new Date(nowMs - 600_000).toISOString(),
        endedAt: new Date(nowMs - 10_000).toISOString(),
        status: 'completed',
        mode: 'driving',
        origin: { name: 'Home', lat: 12.97, lon: 77.59 },
        destination: { name: 'Office Park', lat: 12.99, lon: 77.61 },
        stops: [{ name: 'Coffee Shop', lat: 12.98, lon: 77.60, status: 'completed' }],
        gnssDistanceMeters: 3000,
        drDistanceMeters: 800,
        durationSec: 590,
        outageDurationSec: 90,
        maxReliableSpeedMps: 16.5,
        trackPoints: [[12.97, 77.59, nowMs - 600_000, 1], [12.98, 77.60, nowMs - 300_000, 0], [12.99, 77.61, nowMs - 10_000, 1]]
    });
    await store.saveTrip({
        id: 'trip_week_ago',
        startedAt: new Date(nowMs - 4 * 86400_000 - 300_000).toISOString(),
        endedAt: new Date(nowMs - 4 * 86400_000).toISOString(),
        status: 'ended',
        mode: 'walking',
        origin: { name: 'Park Gate', lat: 12.97, lon: 77.59 },
        destination: { name: 'Station', lat: 12.975, lon: 77.595 },
        gnssDistanceMeters: 900,
        drDistanceMeters: 0,
        durationSec: 600,
        outageDurationSec: 0,
        maxReliableSpeedMps: null
    });
    await store.saveTrip({
        id: 'trip_expired',
        startedAt: new Date(nowMs - 45 * 86400_000 - 300_000).toISOString(),
        endedAt: new Date(nowMs - 45 * 86400_000).toISOString(),
        status: 'completed',
        mode: 'driving',
        gnssDistanceMeters: 5000,
        drDistanceMeters: 0,
        durationSec: 400
    });

    const kept = await store.listTrips();
    assert.equal(kept.length, 2);
    assert.equal(kept.some(t => t.id === 'trip_expired'), false);
    assert.equal(kept[0].actualDistanceMeters, 3800);
    assert.equal(kept[1].maxReliableSpeedMps, null);

    const daily = th.computeAnalytics(kept, 'daily', nowMs);
    assert.equal(daily.tripCount, 1);
    assert.equal(daily.gnssDistanceMeters, 3000);
    assert.equal(daily.drDistanceMeters, 800);
    assert.equal(daily.outageDurationSec, 90);
    assert.equal(daily.maxReliableSpeedMps, 16.5);

    const weekly = th.computeAnalytics(kept, 'weekly', nowMs);
    assert.equal(weekly.tripCount, 2);
    assert.equal(weekly.totalDistanceMeters, 4700);
    assert.equal(weekly.completedCount, 1);
    assert.equal(weekly.endedCount, 1);

    assert.equal(th.filterTrips(kept, { query: 'Coffee' }).length, 1);
    assert.equal(th.filterTrips(kept, { dateFilter: 'today', now: nowMs }).length, 1);

    await store.deleteTrip('trip_week_ago');
    assert.equal((await store.listTrips()).length, 1);
    await store.clearTrips();
    assert.equal((await store.listTrips()).length, 0);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb });
    assert.deepEqual({ ...new h2.ctx.XMapsMapStore().getTripSettings() }, { recordingEnabled: false, retentionDays: 30 });
});

test('Trips PR2: live telemetry recording separates GNSS vs DR distance, outage duration, reliable max speed, and respects opt-out', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const scale = 6371000 * Math.PI / 180;
    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { name: 'North Plaza', lat: 12.9760, lon: 77.5946 };
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    ['layers-sheet', 'offline-confirm-bar', 'offline-rename-bar', 'saved-rename-bar', 'trips-confirm-bar', 'trips-modal', 'voice-confirm-bar', 'voice-modal', 'offline-modal', 'saved-modal', 'search-modal', 'settings-modal']
        .forEach(id => h.getEl(id).classList.add('hidden'));
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_trip_rec',
        schemaVersion: 2,
        name: 'Trip City',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 2,
        poiCount: 0,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                { id: 't1', name: 'Main St', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(12.9735, 77.5946)] },
                { id: 't2', name: 'Main St', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(12.9735, 77.5946), toLocal(dest.lat, dest.lon)] }
            ],
            pois: []
        }
    }));

    await h.pushStep(origin.lat, origin.lon, 10, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'End');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    await h.pushStep(12.9725, 77.5946, 14, 5, 1000);
    await h.pushStep(12.9735, 77.5946, 12, 6, 1000);
    await h.pushStep(12.9740, 77.5946, 0, null, 2000);
    await h.getEl('btn-exit-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    const trips = await store.listTrips();
    assert.equal(trips.length, 1);
    const t = trips[0];
    assert.equal(t.status, 'ended');
    assert.equal(t.destination.name, 'North Plaza');
    assert.ok(t.gnssDistanceMeters > 100 && t.gnssDistanceMeters < 400, `Expected real GNSS dist >100m, got ${t.gnssDistanceMeters}`);
    assert.equal(t.actualDistanceMeters, t.gnssDistanceMeters + t.drDistanceMeters);
    assert.ok(t.actualDistanceMeters < 480, 'Actual travelled distance must NOT copy planned route distance (~489m)');
    assert.ok(t.trackPoints.length >= 2);
    assert.ok(t.maxReliableSpeedMps >= 13.5 && t.maxReliableSpeedMps <= 15.0);

    store.setTripSettings({ recordingEnabled: false });
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    await h.pushStep(12.9742, 77.5946, 8, 5, 500);
    await h.getEl('btn-exit-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await store.listTrips()).length, 1);
});

test('Trips PR3: trips UI renders analytics tabs, filters trips, expands summaries, plots GNSS/DR track on map, and handles deletion/Back', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    ['layers-sheet', 'offline-confirm-bar', 'offline-rename-bar', 'saved-rename-bar', 'trips-confirm-bar', 'trips-modal', 'voice-confirm-bar', 'voice-modal', 'offline-modal', 'saved-modal', 'search-modal', 'settings-modal']
        .forEach(id => h.getEl(id).classList.add('hidden'));
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();
    const anchor = new Date();
    anchor.setHours(12, 0, 0, 0);
    const now = anchor.getTime();
    await store.saveTrip({
        id: 'trip_today',
        startedAt: now - 3600000,
        endedAt: now - 3300000,
        status: 'completed',
        mode: 'driving',
        origin: { name: 'Home Base', lat: 12.9716, lon: 77.5946 },
        destination: { name: 'Tech Park', lat: 12.9800, lon: 77.6100 },
        stops: [{ name: 'Fuel Stop', lat: 12.9750, lon: 77.6000 }],
        actualDistanceMeters: 2400,
        gnssDistanceMeters: 1800,
        drDistanceMeters: 600,
        durationSec: 300,
        outageDurationSec: 45,
        avgSpeedMps: 8,
        maxReliableSpeedMps: 14,
        trackPoints: [
            [12.9716, 77.5946, now - 3600000, 1],
            [12.9750, 77.6000, now - 3450000, 1],
            [12.9775, 77.6050, now - 3380000, 0],
            [12.9800, 77.6100, now - 3300000, 0]
        ]
    });
    await store.saveTrip({
        id: 'trip_old_walk',
        startedAt: now - 15 * 86400000,
        endedAt: now - 15 * 86400000 + 600000,
        status: 'ended',
        mode: 'walking',
        origin: { name: 'Park Gate', lat: 12.9600, lon: 77.5800 },
        destination: { name: 'Library', lat: 12.9650, lon: 77.5850 },
        stops: [],
        actualDistanceMeters: 750,
        gnssDistanceMeters: 750,
        drDistanceMeters: 0,
        durationSec: 600,
        outageDurationSec: 0,
        avgSpeedMps: 1.25,
        maxReliableSpeedMps: null,
        trackPoints: [[12.9600, 77.5800, now - 15 * 86400000, 1], [12.9650, 77.5850, now - 15 * 86400000 + 600000, 1]]
    });

    await h.bottomTrips._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h.getEl('trips-modal').classList.contains('hidden'), false);
    assert.equal(h.getEl('trips-stats-grid').children.length, 7);
    assert.equal(h.getEl('trips-stats-grid').children[0].querySelector('.trip-stat-val').textContent, '1 (1 done)');
    assert.equal(h.getEl('trips-list').children.length, 2);

    await h.tripPeriodMonthly._trigger('click');
    assert.equal(h.getEl('trips-stats-grid').children[0].querySelector('.trip-stat-val').textContent, '2 (1 done)');

    h.getEl('trip-search-input').value = 'Fuel';
    await h.getEl('trip-search-input')._trigger('input', { target: { value: 'Fuel' } });
    assert.equal(h.getEl('trips-list').children.length, 1);

    h.getEl('trip-search-input').value = '';
    await h.getEl('trip-search-input')._trigger('input', { target: { value: '' } });
    h.getEl('trip-date-filter').value = 'today';
    await h.getEl('trip-date-filter')._trigger('change', { target: { value: 'today' } });
    assert.equal(h.getEl('trips-list').children.length, 1);

    h.getEl('trip-date-filter').value = 'all';
    await h.getEl('trip-date-filter')._trigger('change', { target: { value: 'all' } });
    const secondCard = h.getEl('trips-list').children[1];
    await secondCard.querySelector('[data-act="details"]')._trigger('click');
    const expandedHtml = h.getEl('trips-list').children[1].innerHTML;
    assert.ok(expandedHtml.includes('Hide Summary'));
    assert.ok(!expandedHtml.includes('trip-detail-box hidden'));
    assert.ok(expandedHtml.includes('Max reliable: --'));

    const beforePolylines = h.polylineObjects.length;
    await h.getEl('trips-list').children[0].querySelector('[data-act="map"]')._trigger('click');
    assert.equal(h.getEl('trips-modal').classList.contains('hidden'), true);
    assert.equal(h.getEl('btn-clear-trip-overlay').classList.contains('hidden'), false);
    const addedPolylines = h.polylineObjects.slice(beforePolylines);
    assert.equal(addedPolylines.length, 2);
    assert.deepEqual(addedPolylines.map(p => p.color), ['#1A73E8', '#F59E0B']);

    await h.bottomTrips._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    await h.getEl('trips-list').children[1].querySelector('[data-act="delete"]')._trigger('click');
    assert.equal(h.getEl('trips-confirm-bar').classList.contains('hidden'), false);
    assert.equal(h.ctx.window.__xmapsHandleBack(), true);
    assert.equal(h.getEl('trips-confirm-bar').classList.contains('hidden'), true);
    assert.equal((await store.listTrips()).length, 2);

    await h.getEl('trips-list').children[1].querySelector('[data-act="delete"]')._trigger('click');
    await h.getEl('btn-trips-confirm-yes')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.equal((await store.listTrips()).length, 1);
    assert.equal(h.ctx.window.__xmapsHandleBack(), true);
    assert.equal(h.getEl('trips-modal').classList.contains('hidden'), true);
});

test('Trips PR4: offline CSV and GPX export escaping, opt-out mid-session cancellation, and retention pruning on change and startup', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();
    const now = Date.now();
    await store.saveTrip({
        id: 'trip_csv_1',
        startedAt: new Date(now - 3600000).toISOString(),
        endedAt: new Date(now - 3000000).toISOString(),
        status: 'completed',
        mode: 'driving',
        origin: { name: 'Home & "Gate"', lat: 12.9716, lon: 77.5946 },
        destination: { name: 'Airport, T2', lat: 13.1986, lon: 77.7066 },
        stops: [{ name: 'Coffee "Stop"' }],
        actualDistanceMeters: 5200,
        gnssDistanceMeters: 4800,
        drDistanceMeters: 400,
        durationSec: 600,
        outageDurationSec: 30,
        avgSpeedMps: 8.6667,
        maxReliableSpeedMps: null,
        trackPoints: [
            [12.9716, 77.5946, now - 3600000, 1],
            [13.0500, 77.6400, now - 3300000, 0]
        ]
    });
    await store.saveTrip({
        id: 'trip_expired_12d',
        startedAt: new Date(now - 12 * 86400000).toISOString(),
        endedAt: new Date(now - 12 * 86400000 + 300000).toISOString(),
        status: 'ended',
        mode: 'walking',
        origin: { name: 'Old Start' },
        destination: { name: 'Old End' },
        actualDistanceMeters: 300,
        gnssDistanceMeters: 300,
        drDistanceMeters: 0,
        durationSec: 300,
        outageDurationSec: 0,
        trackPoints: [[12.9, 77.5, now - 12 * 86400000, 1]]
    });

    await h.bottomTrips._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    await h.getEl('btn-export-trips-csv')._trigger('click');
    const csvExport = h.ctx.window.__lastExportedFile;
    assert.ok(csvExport && csvExport.filename.endsWith('.csv'));
    assert.equal(csvExport.mimeType, 'text/csv;charset=utf-8');
    const lines = csvExport.content.trim().split('\n');
    assert.equal(lines.length, 3);
    assert.ok(lines[0].includes('actualDistanceMeters,gnssDistanceMeters,drDistanceMeters'));
    assert.ok(lines[1].includes('"Home & ""Gate"""'));
    assert.ok(lines[1].includes('"Airport, T2"'));
    assert.ok(lines[1].endsWith(','));

    await h.getEl('trips-list').children[0].querySelector('[data-act="gpx"]')._trigger('click');
    const gpxExport = h.ctx.window.__lastExportedFile;
    assert.ok(gpxExport && gpxExport.filename.endsWith('.gpx'));
    assert.ok(gpxExport.content.includes('Home &amp; &quot;Gate&quot;'));
    assert.ok(gpxExport.content.includes('<trkpt lat="12.971600" lon="77.594600">'));
    assert.ok(gpxExport.content.includes('<source>dr</source>'));

    h.getEl('setting-trip-retention').value = '7';
    await h.getEl('setting-trip-retention')._trigger('change', { target: { value: '7' } });
    await new Promise(r => setTimeout(r, 20));
    assert.equal((await store.listTrips()).length, 1);

    h.getEl('setting-trip-recording').checked = false;
    await h.getEl('setting-trip-recording')._trigger('change', { target: { checked: false } });
    assert.equal(store.getTripSettings().recordingEnabled, false);

    await store.saveTrip({
        id: 'trip_old_40d',
        startedAt: new Date(now - 40 * 86400000).toISOString(),
        endedAt: new Date(now - 40 * 86400000 + 200000).toISOString(),
        actualDistanceMeters: 100
    });
    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await new h2.ctx.XMapsMapStore().listTrips()).length, 1);
});

test('Trips PR5: end-to-end multi-stop trip recording across restart, GNSS outage split, export, and confirmed clear history', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const scale = 6371000 * Math.PI / 180;
    const origin = { lat: 12.9716, lon: 77.5946 };
    const mid = { name: 'Midway Cafe', lat: 12.9735, lon: 77.5946 };
    const dest = { name: 'North Terminal', lat: 12.9760, lon: 77.5946 };
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h1 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    const store1 = new h1.ctx.XMapsMapStore();
    await store1._tx('regions', 'readwrite', s => s.put({
        id: 'reg_pr5_trip',
        schemaVersion: 2,
        name: 'Metro Grid',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 2,
        poiCount: 0,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                { id: 'r1', name: 'First Ave', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(mid.lat, mid.lon)] },
                { id: 'r2', name: 'Second Ave', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(mid.lat, mid.lon), toLocal(dest.lat, dest.lon)] }
            ],
            pois: []
        }
    }));

    await h1.pushStep(origin.lat, origin.lon, 10, 5, 200);
    h1.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'North');
    h1.ctx.window.xmapsStops.add(mid);
    await h1.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h1.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));

    for (let i = 1; i <= 15; i++) {
        const f = i / 15;
        await h1.pushStep(origin.lat + (mid.lat - origin.lat) * f, origin.lon, 14, 5, 1000);
    }
    await h1.pushStep(mid.lat, mid.lon, 10, 5, 1000);
    assert.equal(h1.ctx.window.xmapsNavControls.getStopsState().stops[0].status, 'completed');
    for (let i = 1; i <= 4; i++) {
        await h1.pushStep(mid.lat + i * 0.0001, origin.lon, 10, null, 1000);
    }
    for (let i = 1; i <= 6; i++) {
        await h1.pushStep(mid.lat + 0.0004 + i * 0.0001, origin.lon, 10, 5, 1000);
    }
    await new Promise(r => setTimeout(r, 40));

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 60));
    assert.equal(h2.getEl('active-nav-bar').classList.contains('hidden'), false);
    const startH2Lat = mid.lat + 0.0010;
    for (let i = 1; i <= 12; i++) {
        const f = i / 12;
        await h2.pushStep(startH2Lat + (dest.lat - startH2Lat) * f, dest.lon, 12, 5, 1000);
    }
    await h2.pushStep(dest.lat, dest.lon, 5, 5, 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(h2.getEl('active-nav-bar').classList.contains('hidden'), true);

    const trips = await new h2.ctx.XMapsMapStore().listTrips();
    assert.equal(trips.length, 1);
    const saved = trips[0];
    assert.equal(saved.status, 'completed');
    assert.equal(saved.stops.length, 1);
    assert.equal(saved.stops[0].name, 'Midway Cafe');
    assert.equal(saved.actualDistanceMeters, saved.gnssDistanceMeters + saved.drDistanceMeters);
    assert.ok(saved.gnssDistanceMeters > 100);
    assert.ok(saved.outageDurationSec >= 0);

    await h2.bottomTrips._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    const analytics = h2.ctx.window.xmapsTrips.getAnalytics('lifetime');
    assert.equal(analytics.tripCount, 1);
    assert.equal(analytics.completedCount, 1);
    assert.ok(h2.ctx.window.xmapsTrips.exportCsv().includes('Midway Cafe'));
    assert.ok(h2.ctx.window.xmapsTrips.exportGpx(saved).includes('<trk>'));

    await h2.getEl('btn-clear-trips')._trigger('click');
    assert.equal(h2.getEl('trips-confirm-bar').classList.contains('hidden'), false);
    await h2.getEl('btn-trips-confirm-yes')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal((await new h2.ctx.XMapsMapStore().listTrips()).length, 0);
});

test('Voice PR1: parses English and Hindi voice commands, protects Home Depot queries, requires end confirmation, and discloses capabilities', () => {
    const rt = loadAppRuntime();
    const vc = rt.ctx.window.XMapsVoiceCommands;

    assert.equal(vc.normalizeLanguage('hi'), 'hi-IN');
    assert.equal(vc.normalizeLanguage('en'), 'en-IN');

    assert.equal(vc.parseVoiceCommand('navigate home').action, 'home');
    assert.equal(vc.parseVoiceCommand('घर ले चलो', { lang: 'hi-IN' }).action, 'home');
    assert.equal(vc.parseVoiceCommand('ghar jao').action, 'home');
    assert.equal(vc.parseVoiceCommand('go to work').action, 'work');
    assert.equal(vc.parseVoiceCommand('दफ्तर चलो', { lang: 'hi-IN' }).action, 'work');

    const shopSearch = vc.parseVoiceCommand('navigate to Home Depot');
    assert.equal(shopSearch.action, 'search');
    assert.equal(shopSearch.query, 'Home Depot');
    assert.equal(shopSearch.autoNavigate, true);

    const hiSearch = vc.parseVoiceCommand('इंडिया गेट ले चलो', { lang: 'hi-IN' });
    assert.equal(hiSearch.action, 'search');
    assert.equal(hiSearch.query, 'इंडिया गेट');
    assert.equal(hiSearch.autoNavigate, true);

    const stopCmd = vc.parseVoiceCommand('add stop Central Mall');
    assert.equal(stopCmd.action, 'add_stop');
    assert.equal(stopCmd.query, 'Central Mall');

    const hiStop = vc.parseVoiceCommand('स्टॉप जोड़ो रेलवे स्टेशन', { lang: 'hi-IN' });
    assert.equal(hiStop.action, 'add_stop');
    assert.equal(hiStop.query, 'रेलवे स्टेशन');

    assert.equal(vc.parseVoiceCommand('select second route').routeIndex, 1);
    assert.equal(vc.parseVoiceCommand('दूसरा रूट चुनो').routeIndex, 1);
    assert.equal(vc.parseVoiceCommand('start navigation').action, 'start_nav');
    assert.equal(vc.parseVoiceCommand('recenter map').action, 'recenter');
    assert.equal(vc.parseVoiceCommand('मेरी लोकेशन दिखाओ').action, 'recenter');
    assert.equal(vc.parseVoiceCommand('mute voice').action, 'mute');
    assert.equal(vc.parseVoiceCommand('आवाज बंद करो').action, 'mute');
    assert.equal(vc.parseVoiceCommand('आवाज़ चालू करो').action, 'unmute');

    const endCmd = vc.parseVoiceCommand('end navigation');
    assert.equal(endCmd.action, 'end_nav');
    assert.equal(endCmd.requiresConfirmation, true);
    assert.equal(vc.parseVoiceCommand('नेविगेशन बंद करो').action, 'end_nav');
    assert.equal(vc.parseVoiceCommand('हाँ', { hasPendingEndConfirm: true }).action, 'confirm_end');
    assert.equal(vc.parseVoiceCommand('नहीं', { hasPendingEndConfirm: true }).action, 'cancel_end');
    assert.equal(vc.parseVoiceCommand('   ').action, 'empty');

    assert.equal(vc.describeSpeechCapability({ nativeSupported: false, webSupported: false }).available, false);
    assert.equal(vc.describeSpeechCapability({ nativeSupported: true, offlineSupported: true }).offlineCapable, true);
    assert.equal(vc.describeSpeechCapability({ nativeSupported: false, webSupported: true, offlineSupported: false }).networkRequired, true);
});

test('Voice PR2: speech controller handles mic permissions, single-shot native start, offline preference, and clean stop without fabricating results', async () => {
    const rt = loadAppRuntime();
    const { createSpeechController } = rt.ctx.window.XMapsVoiceCommands;

    let errMsg = '';
    const unavail = createSpeechController({ onError: (m) => { errMsg = m; } });
    const unavailRes = await unavail.start('en-IN');
    assert.equal(unavailRes.started, false);
    assert.equal(unavailRes.reason, 'unavailable');
    assert.ok(errMsg.includes('Use typed commands'));

    let granted = false;
    const events = {};
    const startedArgs = [];
    let stopCalls = 0;
    const mockSpeechPlugin = {
        async getCapabilities() { return { available: true, onDeviceSupported: true, permissionGranted: granted }; },
        async checkMicPermission() { return { granted }; },
        async requestMicPermission() { return { granted }; },
        async startListening(opts) { startedArgs.push(opts); },
        async stopListening() { stopCalls++; },
        addListener(name, fn) { events[name] = fn; return { remove: () => {} }; }
    };

    const partials = [];
    const results = [];
    const ctrl = createSpeechController({
        nativePlugin: mockSpeechPlugin,
        onPartial: t => partials.push(t),
        onResult: t => results.push(t),
        onError: m => { errMsg = m; }
    });

    const cap = await ctrl.getCapabilities();
    assert.equal(cap.offlineCapable, true);

    const deniedRes = await ctrl.start('hi-IN');
    assert.equal(deniedRes.started, false);
    assert.equal(deniedRes.reason, 'permission_denied');
    assert.equal(errMsg, 'Microphone permission denied');

    granted = true;
    const okRes = await ctrl.start('hi-IN');
    assert.equal(okRes.started, true);
    assert.equal(startedArgs[0].lang, 'hi-IN');
    assert.equal(startedArgs[0].preferOffline, true);
    assert.equal(ctrl.isListening(), true);

    events.speechPartial({ text: 'घर' });
    events.speechResult({ text: 'घर ले चलो' });
    assert.deepEqual(partials, ['घर']);
    assert.deepEqual(results, ['घर ले चलो']);
    assert.equal(ctrl.isListening(), false);

    await ctrl.stop();
    assert.equal(stopCalls, 1);
});

test('Voice PR3 & PR4: offline voice integration handles search, Home/Work shortcuts, stops, route select, recenter, mute, language persistence, and end-nav confirmation', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const stopPlace = { name: 'Bakery Hub', lat: 12.9735, lon: 77.5946 };
    const homePlace = { name: 'My Home', lat: 12.9716, lon: 77.5946 };
    const workPlace = { name: 'Tech Park', lat: 12.9760, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    ['layers-sheet', 'offline-confirm-bar', 'offline-rename-bar', 'saved-rename-bar', 'trips-confirm-bar', 'trips-modal', 'voice-confirm-bar', 'voice-modal', 'offline-modal', 'saved-modal', 'search-modal', 'settings-modal']
        .forEach(id => h.getEl(id).classList.add('hidden'));
    await new Promise(r => setTimeout(r, 20));

    const store = new h.ctx.XMapsMapStore();
    store.setHome(homePlace);
    store.setWork(workPlace);
    store.savePlace(stopPlace);
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_voice_city',
        schemaVersion: 2,
        name: 'Voice City',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 2,
        poiCount: 1,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                { id: 'v1', name: 'Main Ave', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(stopPlace.lat, stopPlace.lon)] },
                { id: 'v2', name: 'Park Blvd', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(stopPlace.lat, stopPlace.lon), toLocal(workPlace.lat, workPlace.lon)] }
            ],
            pois: [{ name: 'Central Hospital', category: 'hospital', lat: 12.9742, lon: 77.5950 }]
        }
    }));

    await h.pushStep(origin.lat, origin.lon, 5, 5, 200);

    await h.getEl('btn-voice-search')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h.getEl('voice-modal').classList.contains('hidden'), false);
    assert.ok(h.getEl('voice-disclosure-box').textContent.includes('works 100% offline'));

    h.getEl('voice-lang-select').value = 'hi-IN';
    await h.getEl('voice-lang-select')._trigger('change', { target: { value: 'hi-IN' } });
    assert.equal(h.ctx.window.xmapsVoice.getStatus().language, 'hi-IN');

    h.getEl('voice-fallback-input').value = 'search Central Hospital';
    await h.getEl('btn-voice-run-text')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h.getEl('voice-modal').classList.contains('hidden'), true);
    assert.equal(h.getEl('search-modal').classList.contains('hidden'), false);
    assert.ok(h.getEl('search-results-list').children.length >= 1);

    await h.ctx.window.xmapsVoice.runText('दफ्तर चलो');
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h.getEl('dest-title').textContent, 'Tech Park');

    await h.ctx.window.xmapsVoice.runText('add stop Bakery Hub');
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h.ctx.window.xmapsStops.getAll().length, 1);
    assert.equal(h.ctx.window.xmapsStops.getAll()[0].name, 'Bakery Hub');

    await h.ctx.window.xmapsVoice.runText('mute voice');
    assert.equal(h.getEl('setting-voice').checked, false);
    await h.ctx.window.xmapsVoice.runText('आवाज़ चालू करो');
    assert.equal(h.getEl('setting-voice').checked, true);

    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), false);

    await h.ctx.window.xmapsVoice.runText('recenter map');
    assert.equal(h.getEl('btn-nav-recenter').classList.contains('hidden'), true);

    await h.ctx.window.xmapsVoice.runText('नेविगेशन बंद करो');
    assert.equal(h.getEl('voice-confirm-bar').classList.contains('hidden'), false);
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), false);

    await h.ctx.window.xmapsVoice.runText('नहीं');
    assert.equal(h.getEl('voice-confirm-bar').classList.contains('hidden'), true);
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), false);

    await h.ctx.window.xmapsVoice.runText('end navigation');
    assert.equal(h.getEl('voice-confirm-bar').classList.contains('hidden'), false);
    await h.getEl('btn-voice-confirm-yes')._trigger('click');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), true);

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h2.ctx.window.xmapsVoice.getStatus().language, 'hi-IN');
});

test('Voice PR5: native speech plugin disclosure, Back cancels single-shot mic, alternative route selection, and start nav by voice', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { name: 'South Plaza', lat: 12.9760, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    ['layers-sheet', 'offline-confirm-bar', 'offline-rename-bar', 'saved-rename-bar', 'trips-confirm-bar', 'trips-modal', 'voice-confirm-bar', 'voice-modal', 'offline-modal', 'saved-modal', 'search-modal', 'settings-modal']
        .forEach(id => h.getEl(id).classList.add('hidden'));
    await new Promise(r => setTimeout(r, 20));

    const speechEvents = {};
    let stopCalls = 0;
    let startCalls = 0;
    h.ctx.Capacitor.Plugins.XMapsSpeech = {
        async getCapabilities() { return { available: true, onDeviceSupported: true, permissionGranted: true }; },
        async checkMicPermission() { return { granted: true }; },
        async requestMicPermission() { return { granted: true }; },
        async startListening() { startCalls++; },
        async stopListening() { stopCalls++; },
        addListener(name, fn) { speechEvents[name] = fn; return { remove: () => {} }; }
    };

    const store = new h.ctx.XMapsMapStore();
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_pr5_voice',
        schemaVersion: 2,
        name: 'Voice Route Grid',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 4,
        poiCount: 0,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [
                { id: 'a1', name: 'Direct Ave', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(dest.lat, dest.lon)] },
                { id: 'b1', name: 'Side St', highway: 'secondary', speed_limit: 40, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(12.9738, 77.5960)] },
                { id: 'b2', name: 'Side St N', highway: 'secondary', speed_limit: 40, one_way: false, points: [toLocal(12.9738, 77.5960), toLocal(dest.lat, dest.lon)] }
            ],
            pois: []
        }
    }));

    await h.pushStep(origin.lat, origin.lon, 5, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'South');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    await h.getEl('btn-voice-search')._trigger('click');
    await new Promise(r => setTimeout(r, 20));
    assert.ok(h.getEl('voice-disclosure-box').textContent.includes('On-device offline speech recognition is preferred'));

    await h.getEl('btn-voice-listen')._trigger('click');
    assert.equal(startCalls, 1);
    assert.equal(h.ctx.window.xmapsVoice.getStatus().listening, true);

    assert.equal(h.ctx.window.__xmapsHandleBack(), true);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(stopCalls >= 1, true);
    assert.equal(h.ctx.window.xmapsVoice.getStatus().listening, false);

    await h.getEl('btn-voice-search')._trigger('click');
    await h.getEl('btn-voice-listen')._trigger('click');
    speechEvents.speechResult({ text: 'दूसरा रूट चुनो' });
    await new Promise(r => setTimeout(r, 30));

    await h.getEl('btn-voice-search')._trigger('click');
    await h.getEl('btn-voice-listen')._trigger('click');
    speechEvents.speechResult({ text: 'नेविगेशन शुरू करो' });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), false);
});

test('I18n & Multilingual TTS: translates EN/HI interface and turn instructions, prefers offline TTS voice, previews, and persists language preference', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));

    const spokenCalls = [];
    const selectedVoices = [];
    h.ctx.Capacitor.Plugins.XMapsTts = {
        async getVoices() {
            return {
                voices: [
                    { id: 'hi-net', locale: 'hi-IN', networkRequired: true },
                    { id: 'hi-off', locale: 'hi-IN', networkRequired: false },
                    { id: 'en-off', locale: 'en-IN', networkRequired: false }
                ]
            };
        },
        async setVoice({ voiceId }) { selectedVoices.push(voiceId); },
        async speak({ text, lang }) { spokenCalls.push({ text, lang }); },
        async stop() {}
    };

    const i18n = h.ctx.window.XMapsI18n;
    assert.equal(i18n.resolveUiLanguage('auto', 'hi-IN'), 'hi');
    assert.equal(i18n.resolveUiLanguage('auto', 'en-US'), 'en');
    const hiTurn = i18n.formatNavigationSpeech({
        step: { type: 'roundabout', exit: 2, roadName: 'MG Road' },
        distMeters: 250,
        lang: 'hi'
    });
    assert.ok(hiTurn.includes('250 मीटर') && hiTurn.includes('एग्ज़िट 2') && hiTurn.includes('MG Road'));

    h.getEl('setting-app-lang').value = 'hi';
    await h.getEl('setting-app-lang')._trigger('change', { target: { value: 'hi' } });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h.ctx.window.xmapsI18n.getLanguage().resolved, 'hi');
    assert.equal(selectedVoices[selectedVoices.length - 1], 'hi-off');
    assert.equal(h.ctx.window.xmapsVoice.getStatus().language, 'hi-IN');

    await h.getEl('btn-tts-preview')._trigger('click');
    assert.equal(spokenCalls[0].lang, 'hi-IN');
    assert.ok(spokenCalls[0].text.includes('हिंदी'));

    const h2 = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(h2.ctx.window.xmapsI18n.getLanguage().pref, 'hi');
    assert.equal(h2.ctx.window.xmapsI18n.getLanguage().resolved, 'hi');
});

test('Lane & Roundabout guidance extracts real OSRM lanes/exits without fabrication and updates HUD pills', async () => {
    const rt = loadAppRuntime();
    const router = new rt.ctx.window.NavigatorsRouter();

    const parsedLane = router._parseOsrmStep({
        name: 'Outer Ring Rd',
        distance: 420,
        duration: 30,
        maneuver: { type: 'roundabout', exit: 3, location: [77.6, 12.97] },
        intersections: [{
            lanes: [
                { valid: false, indications: ['left'] },
                { valid: true, indications: ['straight'] },
                { valid: true, indications: ['right'] }
            ]
        }]
    });
    assert.equal(parsedLane.exit, 3);
    assert.equal(parsedLane.lanes.length, 3);
    assert.equal(parsedLane.lanes[0].valid, false);
    assert.equal(parsedLane.lanes[1].valid, true);
    assert.ok(parsedLane.instruction.includes('exit 3'));

    const parsedNoLane = router._parseOsrmStep({
        name: 'Cross St',
        distance: 90,
        duration: 8,
        maneuver: { type: 'turn', modifier: 'uturn', location: [77.6, 12.97] }
    });
    assert.equal(parsedNoLane.exit, null);
    assert.equal(parsedNoLane.lanes, null);
    assert.ok(parsedNoLane.instruction.includes('U-turn'));

    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { lat: 12.9760, lon: 77.5946 };
    const h = createInteractiveDomHarness({
        online: true,
        fetchImpl: async (url) => {
            if (String(url).includes('router.project-osrm.org')) {
                return {
                    ok: true,
                    json: async () => ({
                        code: 'Ok',
                        routes: [{
                            distance: 490,
                            duration: 45,
                            geometry: { coordinates: [[origin.lon, origin.lat], [77.5946, 12.9735], [dest.lon, dest.lat]] },
                            legs: [{
                                steps: [
                                    {
                                        name: 'Ring Rd',
                                        distance: 250,
                                        duration: 22,
                                        maneuver: { type: 'roundabout', exit: 2, location: [origin.lon, origin.lat] },
                                        intersections: [{ lanes: [{ valid: false, indications: ['left'] }, { valid: true, indications: ['straight'] }] }]
                                    },
                                    {
                                        name: 'Dest St',
                                        distance: 240,
                                        duration: 23,
                                        maneuver: { type: 'arrive', location: [dest.lon, dest.lat] }
                                    }
                                ]
                            }]
                        }]
                    })
                };
            }
            return { ok: false, status: 503 };
        }
    });
    await new Promise(r => setTimeout(r, 20));
    await h.pushStep(origin.lat, origin.lon, 8, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, 'Circle Plaza', 'Ring Rd');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    await h.getEl('btn-start-navigation')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h.getEl('nav-exit-badge').classList.contains('hidden'), false);
    assert.equal(h.getEl('nav-exit-badge').textContent, 'Exit 2');
    assert.equal(h.getEl('nav-lanes-bar').classList.contains('hidden'), false);
    assert.equal(h.getEl('nav-lanes-bar').children.length, 2);
});

test('Collections & Import/Export: validates CSV/GPX/GeoJSON, previews duplicates cleanly, preserves anchors/favourites, and manages custom lists offline', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();
    store.setHome({ name: 'Home Base', lat: 12.9716, lon: 77.5946 });
    store.savePlace({ name: 'Fav Cafe', lat: 12.9750, lon: 77.6000 }, { category: 'favourite', isFavourite: true });

    const csvText = [
        'name,lat,lon,address',
        'Home Base,12.9716,77.5946,Duplicate Anchor',
        'Bad Coords,120.5,77.6,Invalid Lat',
        'City Library,12.9780,77.5990,Cubbon Park',
        'Botanical Garden,12.9507,77.5848,Lalbagh'
    ].join('\n');

    h.getEl('collection-name-input').value = 'Weekend Spots';
    h.getEl('collection-icon-select').value = 'nature';
    await h.getEl('btn-create-collection')._trigger('click');
    const cols = store.getCollections();
    assert.equal(cols.length, 1);
    assert.equal(cols[0].name, 'Weekend Spots');

    const preview = h.ctx.window.xmapsSavedIo.previewImport(csvText, 'spots.csv');
    assert.equal(preview.validPlaces.length, 2);
    assert.equal(preview.duplicates.length, 1);
    assert.equal(preview.invalidCount, 1);
    assert.equal(h.getEl('saved-import-preview').classList.contains('hidden'), false);

    await h.getEl('btn-confirm-import')._trigger('click');
    assert.equal(h.getEl('saved-import-preview').classList.contains('hidden'), true);
    assert.equal(store.getHome().name, 'Home Base');
    assert.equal(store.getFavouritePlaces().length, 1);
    const listPlaces = store.querySavedPlaces({ collectionId: cols[0].id, sortBy: 'name' });
    assert.equal(listPlaces.length, 2);
    assert.equal(listPlaces[0].name, 'Botanical Garden');

    const gpxOut = h.ctx.window.xmapsSavedIo.exportPlaces('gpx', cols[0]);
    const rePreviewGpx = h.ctx.window.XMapsCollectionsIo.previewPlacesImport(gpxOut, 'weekend.gpx', []);
    assert.equal(rePreviewGpx.validPlaces.length, 2);

    const geoOut = h.ctx.window.xmapsSavedIo.exportPlaces('geojson', cols[0]);
    const rePreviewGeo = h.ctx.window.XMapsCollectionsIo.previewPlacesImport(geoOut, 'weekend.geojson', []);
    assert.equal(rePreviewGeo.validPlaces.length, 2);

    store.deleteCollection(cols[0].id);
    assert.equal(store.getCollections().length, 0);
    assert.equal(store.getSavedPlaces().length, 4);
});

test('Fuel, EV Routing & Trip Cost: calculates fuel/EV estimates, discovers real OSM/offline EV chargers without fake occupancy, and separates estimated vs actual trip expenses', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const mid = { lat: 12.9738, lon: 77.5946 };
    const dest = { name: 'Airport East', lat: 12.9760, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({
        sharedStorage,
        sharedIdb,
        online: true,
        fetchImpl: async (url) => {
            if (String(url).includes('overpass-api.de')) {
                return {
                    ok: true,
                    json: async () => ({
                        elements: [{
                            lat: mid.lat,
                            lon: mid.lon + 0.0005,
                            tags: { name: 'Bescom Fast Hub', 'socket:ccs2': '2', 'socket:ccs2:output': '60 kW' }
                        }]
                    })
                };
            }
            if (String(url).includes('router.project-osrm.org')) {
                return {
                    ok: true,
                    json: async () => ({
                        code: 'Ok',
                        routes: [{
                            distance: 150000,
                            duration: 7200,
                            geometry: { coordinates: [[origin.lon, origin.lat], [mid.lon, mid.lat], [dest.lon, dest.lat]] },
                            legs: [{ steps: [{ name: 'NH44', distance: 150000, duration: 7200, maneuver: { type: 'depart', location: [origin.lon, origin.lat] } }] }]
                        }]
                    })
                };
            }
            return { ok: false, status: 503 };
        }
    });
    await new Promise(r => setTimeout(r, 20));
    const store = new h.ctx.XMapsMapStore();

    const ve = h.ctx.window.XMapsVehicleEnergy;
    const cngEst = ve.estimateRouteEnergyAndCost(22000, { fuelType: 'cng', efficiencyKmPerUnit: 22, fuelPricePerUnit: 78, currency: 'INR' }, 'driving');
    assert.equal(cngEst.unitLabel, 'kg');
    assert.equal(cngEst.estimatedCost, 78);
    assert.equal(ve.estimateRouteEnergyAndCost(22000, { fuelType: 'petrol' }, 'walking').applicable, false);

    h.getEl('setting-fuel-type').value = 'electric';
    await h.getEl('setting-fuel-type')._trigger('change', { target: { value: 'electric' } });
    h.getEl('setting-ev-soc').value = '30';
    await h.getEl('setting-ev-soc')._trigger('change', { target: { value: '30' } });
    assert.equal(h.getEl('ev-profile-fields').classList.contains('hidden'), false);

    await h.pushStep(origin.lat, origin.lon, 10, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, dest.name, 'East');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));

    assert.equal(h.getEl('route-energy-summary').classList.contains('hidden'), false);
    assert.ok(h.getEl('route-energy-summary').textContent.includes('kWh'));
    assert.ok(h.getEl('route-energy-summary').textContent.includes('Charging stop recommended'));

    const stations = await h.ctx.window.xmapsEnergy.findEvChargers();
    assert.equal(stations.length, 1);
    assert.equal(stations[0].powerKw, 60);
    assert.ok(stations[0].availabilityStatus.includes('Unknown'));
    await h.getEl('ev-chargers-list').children[0].querySelector('[data-act="add-ev"]')._trigger('click');
    assert.equal(h.ctx.window.xmapsStops.getAll().length, 1);
    assert.equal(h.ctx.window.xmapsStops.getAll()[0].name, 'Bescom Fast Hub');

    await store.saveTrip({
        id: 'trip_cost_1',
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        status: 'completed',
        mode: 'driving',
        actualDistanceMeters: 20000,
        gnssDistanceMeters: 20000,
        estimatedCost: 160,
        actualExpense: null,
        currency: 'INR',
        fuelType: 'electric'
    });
    const statsBefore = h.ctx.window.XMapsTripHistory.computeAnalytics(await store.listTrips(), 'lifetime');
    assert.equal(statsBefore.estimatedCostTotal, 160);
    assert.equal(statsBefore.actualExpenseTotal, 0);

    await store.setTripActualExpense('trip_cost_1', 210);
    const statsAfter = h.ctx.window.XMapsTripHistory.computeAnalytics(await store.listTrips(), 'lifetime');
    assert.equal(statsAfter.estimatedCostTotal, 160);
    assert.equal(statsAfter.actualExpenseTotal, 210);
});

test('Offline Auto-Updates & Real-Time Traffic: respects Wi-Fi/battery/nav guards, preserves maps on update failure, and never fakes unavailable traffic', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    let allowGoodTraffic = false;
    let mockUnmetered = false;
    let mockBatteryPct = 15;
    let overpassCalls = 0;

    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { lat: 12.9760, lon: 77.5946 };
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];

    const h = createInteractiveDomHarness({
        sharedStorage,
        sharedIdb,
        online: true,
        fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('overpass-api.de')) {
                overpassCalls++;
                if (overpassCalls === 1) return { ok: false, status: 503 };
                return {
                    ok: true,
                    json: async () => ({
                        elements: [{
                            type: 'way',
                            id: 701,
                            tags: { name: 'Updated Main St', highway: 'primary', maxspeed: '50' },
                            geometry: [{ lat: origin.lat, lon: origin.lon }, { lat: dest.lat, lon: dest.lon }]
                        }]
                    })
                };
            }
            if (u.includes('traffic.example/flow')) {
                if (!allowGoodTraffic) return { ok: false, status: 503 };
                return {
                    ok: true,
                    json: async () => ({
                        segments: [{
                            coords: [[origin.lat, origin.lon], [12.9735, 77.5946]],
                            speedKmh: 10,
                            freeFlowKmh: 45,
                            delaySec: 180
                        }]
                    })
                };
            }
            if (u.includes('router.project-osrm.org')) {
                return {
                    ok: true,
                    json: async () => ({
                        code: 'Ok',
                        routes: [
                            {
                                distance: 500,
                                duration: 120,
                                geometry: { coordinates: [[origin.lon, origin.lat], [dest.lon, dest.lat]] },
                                legs: [{ steps: [{ name: 'Direct St', distance: 500, duration: 120, maneuver: { type: 'depart', location: [origin.lon, origin.lat] } }] }]
                            },
                            {
                                distance: 650,
                                duration: 150,
                                geometry: { coordinates: [[origin.lon, origin.lat], [77.596, 12.9735], [dest.lon, dest.lat]] },
                                legs: [{ steps: [{ name: 'Bypass Rd', distance: 650, duration: 150, maneuver: { type: 'depart', location: [origin.lon, origin.lat] } }] }]
                            }
                        ]
                    })
                };
            }
            return { ok: false, status: 503 };
        }
    });
    await new Promise(r => setTimeout(r, 20));
    h.ctx.Capacitor.Plugins.XMapsNative.getCapabilities = async () => ({
        hasAccelerometer: true,
        hasGyroscope: true,
        hasRotationVector: true,
        online: true,
        unmetered: mockUnmetered,
        battery: { pct: mockBatteryPct, charging: false },
        permission: { status: 'precise' },
        storage: { freeBytes: 1e9 }
    });

    const store = new h.ctx.XMapsMapStore();
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_stale_1',
        schemaVersion: 2,
        name: 'Stale Area',
        origin,
        radiusMeters: 2000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date(Date.now() - 20 * 86400000).toISOString(),
        sizeBytes: 2048,
        roadCount: 1,
        poiCount: 0,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [{ id: 'old1', name: 'Legacy St', highway: 'primary', speed_limit: 40, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(dest.lat, dest.lon)] }],
            pois: []
        }
    }));

    assert.equal(store.detectOutdatedRegions(await store.listRegions({ validOnly: true }), 14).length, 1);

    h.ctx.window.xmapsOfflineUpdates.setPrefs({ autoUpdateEnabled: true, wifiOnly: true, maxAgeDays: 14 });
    const skippedWifi = await h.ctx.window.xmapsOfflineUpdates.runCheck(false);
    assert.equal(skippedWifi.reason, 'wifi_required');

    mockUnmetered = true;
    const skippedBat = await h.ctx.window.xmapsOfflineUpdates.runCheck(false);
    assert.equal(skippedBat.reason, 'low_battery');

    mockBatteryPct = 85;
    const failedUpd = await h.ctx.window.xmapsOfflineUpdates.runCheck(false);
    assert.deepEqual([...failedUpd.failedIds], ['reg_stale_1']);
    const stillValid = await store.getRegion('reg_stale_1');
    assert.equal(stillValid.status, 'ready');
    assert.equal(stillValid.data.roads[0].name, 'Legacy St');

    const okUpd = await h.ctx.window.xmapsOfflineUpdates.runCheck(false);
    assert.deepEqual([...okUpd.updatedIds], ['reg_stale_1']);
    const updatedReg = await store.getRegion('reg_stale_1');
    assert.equal(updatedReg.data.roads[0].name, 'Updated Main St');

    h.ctx.window.xmapsTraffic.setConfig({ enabled: true, endpointUrl: '' });
    await h.pushStep(origin.lat, origin.lon, 8, 5, 200);
    h.ctx.window.setDestination(dest.lat, dest.lon, 'North Point', 'End');
    await h.getEl('btn-dest-directions')._trigger('click');
    await new Promise(r => setTimeout(r, 40));
    assert.ok(h.getEl('route-traffic-banner').textContent.includes('baseline speeds'));
    assert.equal(h.getEl('traffic-faster-bar').classList.contains('hidden'), true);

    allowGoodTraffic = true;
    h.ctx.window.xmapsTraffic.setConfig({ enabled: true, endpointUrl: 'https://traffic.example/flow' });
    await new Promise(r => setTimeout(r, 40));
    assert.equal(h.getEl('traffic-faster-bar').classList.contains('hidden'), false);
    await h.getEl('btn-accept-faster-route')._trigger('click');
    assert.equal(h.getEl('traffic-faster-bar').classList.contains('hidden'), true);
});

test('Android Auto integration syncs route/maneuver/saved-places state and executes head-unit commands cleanly', async () => {
    const sharedStorage = new Map();
    const sharedIdb = createMockIndexedDb();
    const origin = { lat: 12.9716, lon: 77.5946 };
    const dest = { name: 'Central Plaza', lat: 12.9760, lon: 77.5946 };
    const h = createInteractiveDomHarness({ sharedStorage, sharedIdb, online: false });
    await new Promise(r => setTimeout(r, 20));

    const syncedStates = [];
    h.ctx.Capacitor.Plugins.XMapsNative.syncCarState = async (payload) => {
        syncedStates.push(payload);
    };

    const store = new h.ctx.XMapsMapStore();
    store.setHome({ name: 'Home Base', lat: 12.9716, lon: 77.5946 });
    const scale = 6371000 * Math.PI / 180;
    const toLocal = (la, lo) => [(lo - origin.lon) * scale * Math.cos(origin.lat * Math.PI / 180), (la - origin.lat) * scale];
    await store._tx('regions', 'readwrite', s => s.put({
        id: 'reg_car_auto',
        schemaVersion: 2,
        name: 'Car Grid',
        origin,
        radiusMeters: 3000,
        bbox: [12.95, 77.57, 13.0, 77.63],
        downloadedAt: new Date().toISOString(),
        sizeBytes: 2048,
        roadCount: 1,
        poiCount: 0,
        status: 'ready',
        data: {
            origin,
            bounds: [12.95, 77.57, 13.0, 77.63],
            roads: [{ id: 'c1', name: 'Ring Rd', highway: 'primary', speed_limit: 50, one_way: false, points: [toLocal(origin.lat, origin.lon), toLocal(dest.lat, dest.lon)] }],
            pois: []
        }
    }));

    await h.pushStep(origin.lat, origin.lon, 8, 5, 200);
    h.ctx.window.xmapsCarAuto.dispatchCommand({ action: 'select_destination', label: dest.name, lat: dest.lat, lon: dest.lon });
    await new Promise(r => setTimeout(r, 40));
    assert.ok(syncedStates.some(s => s.uiMode === 'route' && s.destinationName === 'Central Plaza' && s.savedPlaces.length >= 1));

    h.ctx.window.xmapsCarAuto.dispatchCommand({ action: 'start_navigation' });
    await new Promise(r => setTimeout(r, 40));
    await h.pushStep(12.9735, 77.5946, 10, 5, 1000);
    assert.ok(syncedStates.some(s => s.uiMode === 'nav' && s.destinationName === 'Central Plaza'));

    h.ctx.window.xmapsCarAuto.dispatchCommand({ action: 'toggle_mute' });
    assert.equal(h.getEl('setting-voice').checked, false);

    h.ctx.window.xmapsCarAuto.dispatchCommand({ action: 'stop_navigation' });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(h.getEl('active-nav-bar').classList.contains('hidden'), true);
});

test('UI & Material SVG polish: removes legacy unicode glyphs from icon controls and preserves Settings tab integration', async () => {
    const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf8');
    for (const glyph of ['★', '☆', '✎', '✕', '⌂', '▤', '◎', '⌖', '↑', '↓']) {
        assert.equal(html.includes(glyph), false, `Unexpected unicode glyph ${glyph} in index.html`);
    }
    const h = createInteractiveDomHarness({ online: false });
    ['layers-sheet', 'offline-confirm-bar', 'offline-rename-bar', 'saved-rename-bar', 'trips-confirm-bar', 'trips-modal', 'voice-confirm-bar', 'voice-modal', 'offline-modal', 'saved-modal', 'search-modal', 'settings-modal']
        .forEach(id => h.getEl(id).classList.add('hidden'));
    await new Promise(r => setTimeout(r, 20));
    await h.getEl('btn-open-settings')._trigger('click');
    assert.equal(h.getEl('settings-modal').classList.contains('hidden'), false);
    assert.equal(h.ctx.window.__xmapsHandleBack(), true);
    assert.equal(h.getEl('settings-modal').classList.contains('hidden'), true);
});
