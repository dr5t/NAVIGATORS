class GnssStateMachine {
    constructor() {
        this.state = 'STANDBY';
        this.timeInCurrentState = 0;
    }

    update(gnssData, dt) {
        let acc = gnssData ? gnssData.accuracy : 999.0;
        if (gnssData === null) acc = 999.0;
        this.timeInCurrentState += dt;

        switch (this.state) {
            case 'STANDBY':
                if (acc <= 20.0) {
                    this.state = 'NORMAL';
                    this.timeInCurrentState = 0;
                } else if (acc <= 50.0) {
                    this.state = 'GNSS_DEGRADED';
                    this.timeInCurrentState = 0;
                }
                break;
            case 'NORMAL':
                if (acc > 20.0 && this.timeInCurrentState > 1.0) {
                    this.state = acc > 50.0 ? 'DEAD_RECKONING' : 'GNSS_DEGRADED';
                    this.timeInCurrentState = 0;
                } else if (acc <= 20.0) {
                    this.timeInCurrentState = 0;
                }
                break;
            case 'GNSS_DEGRADED':
                if (acc > 50.0 && this.timeInCurrentState > 2.5) {
                    this.state = 'DEAD_RECKONING';
                    this.timeInCurrentState = 0;
                } else if (acc <= 20.0 && this.timeInCurrentState > 1.5) {
                    this.state = 'NORMAL';
                    this.timeInCurrentState = 0;
                }
                break;
            case 'DEAD_RECKONING':
                if (acc <= 50.0) {
                    this.state = 'REACQUIRING';
                    this.timeInCurrentState = 0;
                }
                break;
            case 'REACQUIRING':
                if (acc <= 20.0 && this.timeInCurrentState > 3.0) {
                    this.state = 'NORMAL';
                    this.timeInCurrentState = 0;
                } else if (acc > 50.0) {
                    this.state = 'DEAD_RECKONING';
                    this.timeInCurrentState = 0;
                }
                break;
        }
        return this.state;
    }
}

class VehicleMotionDetector {
    constructor() {
        this.accelThreshold = 0.035;
        this.gyroThreshold = 0.008;
        this.maxGyroThreshold = 0.08;
        this.windowSize = 15;
        this.gravity = 9.81;
        this.accelBuffer = [];
        this.gyroBuffer = [];
        this.isStationary = false;
        this.motionState = 'UNKNOWN';
        this.motionReason = 'insufficient data';
        this.stationaryDwell = 0.0;
        this.movingDwell = 0.0;
        this.consecutiveMoving = 0;
    }

    reset() {
        this.accelBuffer = [];
        this.gyroBuffer = [];
        this.isStationary = false;
        this.motionState = 'UNKNOWN';
        this.motionReason = 'insufficient data';
        this.stationaryDwell = 0.0;
        this.movingDwell = 0.0;
        this.consecutiveMoving = 0;
    }

    update(accel, gyro, speed, dt = 0.1) {
        this.accelBuffer.push([...accel]);
        this.gyroBuffer.push([...gyro]);
        if (this.accelBuffer.length > this.windowSize) {
            this.accelBuffer.shift();
            this.gyroBuffer.shift();
        }
        if (this.accelBuffer.length < 5) {
            this.isStationary = false;
            this.motionState = 'UNKNOWN';
            this.motionReason = 'insufficient data';
            return false;
        }

        const accelMags = this.accelBuffer.map(a => Math.hypot(a[0], a[1], a[2]));
        const accelMean = accelMags.reduce((a, b) => a + b, 0) / accelMags.length;
        const accelVar = accelMags.reduce((acc, val) => acc + Math.pow(val - accelMean, 2), 0) / accelMags.length;
        const latestAccelMag = accelMags[accelMags.length - 1];
        const dynamicAccel = Math.abs(latestAccelMag - this.gravity);

        const gyroMags = this.gyroBuffer.map(g => Math.hypot(g[0], g[1], g[2]));
        const maxGyro = Math.max(...gyroMags);

        const hasGnssSpeed = (speed !== null && speed !== undefined && Number.isFinite(speed));
        if (hasGnssSpeed) {
            if (speed >= 0.8) {
                this.motionState = 'MOVING';
                this.motionReason = `GNSS speed (${speed.toFixed(1)} m/s)`;
                this.stationaryDwell = 0.0;
                this.movingDwell += dt;
            } else if (speed < 0.4) {
                const imuStationary = (accelVar < this.accelThreshold && maxGyro < this.maxGyroThreshold && dynamicAccel < 0.35);
                this.stationaryDwell += dt;
                if ((imuStationary && this.stationaryDwell >= 1.0) || this.stationaryDwell >= 1.5) {
                    this.motionState = 'STATIONARY';
                    this.motionReason = 'Zero speed dwell';
                    this.movingDwell = 0.0;
                }
            } else {
                this.motionState = 'MOVING';
                this.motionReason = 'Low speed travel';
                this.stationaryDwell = 0.0;
            }
        } else {
            if (this.motionState === 'MOVING' || this.motionState === 'UNKNOWN') {
                const isVeryQuiet = (accelVar < 0.025 && maxGyro < 0.06 && dynamicAccel < 0.25);
                if (isVeryQuiet) {
                    this.stationaryDwell += dt;
                    if (this.stationaryDwell >= 1.5) {
                        this.motionState = 'STATIONARY';
                        this.motionReason = 'IMU stationary dwell';
                        this.movingDwell = 0.0;
                    } else {
                        this.motionState = 'MOVING';
                        this.motionReason = 'IMU settling';
                    }
                } else {
                    this.stationaryDwell = 0.0;
                    this.movingDwell += dt;
                    this.motionState = 'MOVING';
                    this.motionReason = 'IMU motion';
                }
            } else {
                const motionDetected = (accelVar > 0.040 || maxGyro > 0.10 || dynamicAccel > 0.40);
                if (motionDetected) {
                    this.consecutiveMoving++;
                    if (this.consecutiveMoving >= 3) {
                        this.motionState = 'MOVING';
                        this.motionReason = 'IMU motion detected';
                        this.stationaryDwell = 0.0;
                        this.consecutiveMoving = 0;
                    }
                } else {
                    this.consecutiveMoving = 0;
                    this.motionState = 'STATIONARY';
                    this.motionReason = 'IMU quiet';
                }
            }
        }

        this.isStationary = (this.motionState === 'STATIONARY');
        return this.isStationary;
    }
}

class XMapsNavEngine {
    constructor(callbacks = {}) {
        this.callbacks = callbacks;
        this.isCapturing = false;
        this.navigationMode = 'vehicle';
        this.stepLength = 0.7;

        this.currentAccel = [0, 0, 9.81];
        this.currentGyro = [0, 0, 0];
        this.currentCompassHeading = undefined;
        this.currentGnss = null;
        this.windowSize = 200;
        this.sensorBuffer = [];
        this.sensorTimes = [];

        this.session = null;
        this.modelLoading = false;
        this.modelContract = null;
        this.imuFilter = new CausalIMUFilter(false);
        this.profiler = typeof DeviceProfiler !== 'undefined' ? new DeviceProfiler() : { record() {}, reset() {} };

        this.initialized = false;
        this.refLat = 0;
        this.refLon = 0;
        this.metersPerDegree = 6371000 * Math.PI / 180;
        this.lonScale = this.metersPerDegree;

        this.ekf = new ExtendedKalmanFilter();
        this.aligner = new PhoneVehicleAligner();
        this.roadNetwork = new RoadNetwork();
        this.localMap = null;
        this.mapMatcher = new GeometricMapMatcher(this.roadNetwork, 30.0);

        this.gnssStateMachine = new GnssStateMachine();
        this.motionDetector = new VehicleMotionDetector();
        this.walker = null;

        this.gnssOutageForced = false;
        this.gnssGeneration = 0;
        this.inferenceRunning = false;
        this.lastGnssTime = -Infinity;
        this.lastMotionTime = -Infinity;
        this.observedEffectiveRate = 10.0;
        this.lastTime = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000.0;
        this.loopInterval = null;
        this.gnssAvailable = false;
        this.zuptActive = false;
        this.hasAccelerometer = true;
        this.hasGyroscope = true;
        this.lastError = '';

        this.nativePlugin = null;
        this.nativeHandles = [];
        this.watchId = undefined;
        this.gnssDistance = 0;
        this.lastGnssSample = null;
        this.lastGnssAcceptTime = 0;
        this.powerProfile = 'explore';
        this.backgroundPaused = false;
        this._loopTick = 0;

        if (typeof ort !== 'undefined') {
            ort.env.wasm.wasmPaths = new URL('./vendor/onnxruntime/', document.baseURI).href;
            ort.env.wasm.numThreads = 1;
            ort.env.wasm.proxy = false;
        }
    }

    setOriginAnchor(lat, lon) {
        this.refLat = lat;
        this.refLon = lon;
        this.metersPerDegree = 6371000 * Math.PI / 180;
        this.lonScale = this.metersPerDegree * Math.cos(lat * Math.PI / 180);
    }

    toENU(lat, lon) {
        if (this.localMap) return this.localMap.toENU(lat, lon);
        return [
            (lon - this.refLon) * this.lonScale,
            (lat - this.refLat) * this.metersPerDegree
        ];
    }

    toLatLon(enu) {
        if (this.localMap) return this.localMap.toLatLon(enu);
        return [
            this.refLat + enu[1] / this.metersPerDegree,
            this.refLon + enu[0] / this.lonScale
        ];
    }

    setLocalMap(localMap) {
        const currentGeo = this.initialized ? this.toLatLon(this.ekf.getPosition()) : null;
        this.localMap = localMap;
        this.roadNetwork.segments = [];
        if (localMap && localMap.data && Array.isArray(localMap.data.roads)) {
            for (const road of localMap.data.roads) {
                this.roadNetwork.addRoad(road.points, road.id, road.name, road.speed_limit, road.one_way, road);
            }
            this.roadNetwork.buildSpatialHash();
            this.setOriginAnchor(localMap.data.origin.lat, localMap.data.origin.lon);
            if (currentGeo && this.initialized) {
                const reAnchored = this.localMap.toENU(currentGeo[0], currentGeo[1]);
                this.ekf.x[0][0] = reAnchored[0];
                this.ekf.x[1][0] = reAnchored[1];
                if (this.walker && this.walker.position) {
                    this.walker.position = reAnchored;
                }
            }
        }
    }

    async initModel() {
        if (this.session) return true;
        if (this.modelLoading) return false;
        if (typeof ort === 'undefined') {
            this.lastError = 'ONNX Runtime Web unavailable.';
            return false;
        }

        this.modelLoading = true;
        try {
            const contractResp = await fetch('./model.contract.json');
            if (!contractResp.ok) throw new Error('Model contract missing');
            const contract = await contractResp.json();
            if (contract.mean?.length !== 6 || contract.std?.length !== 6 ||
                !contract.mean.every(Number.isFinite) || !contract.std.every(v => Number.isFinite(v) && v > 0)) {
                throw new Error('Invalid model normalization contract');
            }
            this.modelContract = contract;
            this.windowSize = contract.window_size;

            const modelResp = await fetch('./model.onnx');
            if (!modelResp.ok) throw new Error('Failed to load model.onnx');
            const modelBytes = new Uint8Array(await modelResp.arrayBuffer());

            let external = null;
            if (contract.external_data) {
                const extResp = await fetch('./model.onnx.data');
                if (!extResp.ok) throw new Error('Failed to load model.onnx.data');
                external = await extResp.arrayBuffer();
            }

            this.session = await ort.InferenceSession.create(modelBytes, {
                executionProviders: ['wasm'],
                externalData: external ? [{ path: 'model.onnx.data', data: external }] : []
            });
            this.modelLoading = false;
            this._emit('modelReady', { contract });
            return true;
        } catch (err) {
            this.modelLoading = false;
            this.lastError = err.message || 'Model initialization failed';
            this._emit('modelError', { error: this.lastError });
            return false;
        }
    }

    _emit(type, payload) {
        if (this.callbacks && typeof this.callbacks[type] === 'function') {
            this.callbacks[type](payload);
        }
    }

    async detectNativeBridge() {
        const plugin = typeof window !== 'undefined' && window.Capacitor?.Plugins?.XMapsNative;
        this.nativePlugin = plugin || null;
        if (this.nativePlugin) {
            try {
                const caps = await this.nativePlugin.getCapabilities();
                this.hasAccelerometer = Boolean(caps.hasAccelerometer);
                this.hasGyroscope = Boolean(caps.hasGyroscope);
                return caps;
            } catch (e) {
            }
        }
        return null;
    }

    async start(mode = 'vehicle', stepLength = 0.7) {
        if (this.isCapturing && this.navigationMode === mode) return true;
        if (this.isCapturing) await this.stop();

        this.navigationMode = mode === 'walking' ? 'walking' : 'vehicle';
        this.stepLength = Number.isFinite(stepLength) ? Math.min(1.2, Math.max(0.3, stepLength)) : 0.7;
        await this.detectNativeBridge();

        if (this.navigationMode === 'vehicle' && !this.session) {
            await this.initModel();
        }

        this.isCapturing = true;
        this.initialized = false;
        this.currentGnss = null;
        this.lastGnssTime = -Infinity;
        this.lastMotionTime = -Infinity;
        this.gnssOutageForced = false;
        this.ekf = new ExtendedKalmanFilter();
        this.gnssStateMachine = new GnssStateMachine();
        this.motionDetector.reset();
        this.aligner.reset();
        this.imuFilter = new CausalIMUFilter(false);
        this.sensorBuffer = [];
        this.sensorTimes = [];
        this.drDuration = 0;
        this.drDistanceTraveled = 0;
        this.walker = this.navigationMode === 'walking' ? new PedestrianTracker(this.stepLength) : null;
        this.lastTime = performance.now() / 1000.0;

        if (this.nativePlugin) {
            const h1 = await this.nativePlugin.addListener('imuSample', (s) => this.ingestImuSample(s));
            const h2 = await this.nativePlugin.addListener('gnssFix', (g) => this.ingestGnssFix(g));
            this.nativeHandles.push(h1, h2);
            await this.nativePlugin.startSensors();
        } else {
            this._startWebFallbackListeners();
        }

        this.loopInterval = setInterval(() => this.runInferenceLoop(), 100);
        this._emit('update', {
            status: 'standby',
            gnss_state: 'STANDBY',
            nav_mode: this.ekf.mode,
            has_imu: this.hasAccelerometer && this.hasGyroscope
        });
        return true;
    }

    async stop() {
        this.isCapturing = false;
        this.gnssGeneration++;
        if (this.loopInterval) {
            clearInterval(this.loopInterval);
            this.loopInterval = null;
        }
        if (this.nativePlugin) {
            for (const h of this.nativeHandles) {
                try { await h.remove(); } catch (e) {}
            }
            this.nativeHandles = [];
            try { await this.nativePlugin.stopSensors(); } catch (e) {}
        }
        this._stopWebFallbackListeners();
        this._emit('update', {
            status: 'stopped',
            gnss_state: 'STANDBY'
        });
    }

    _startWebFallbackListeners() {
        this.handleMotion = (event) => {
            if (!event.accelerationIncludingGravity && !event.rotationRate) return;
            const toRad = Math.PI / 180;
            const accel = event.accelerationIncludingGravity || { x: 0, y: 0, z: 9.81 };
            const gyro = event.rotationRate || { beta: 0, gamma: 0, alpha: 0 };
            this.ingestImuSample({
                ax: accel.x || 0,
                ay: accel.y || 0,
                az: accel.z || 0,
                gx: (gyro.beta || 0) * toRad,
                gy: (gyro.gamma || 0) * toRad,
                gz: (gyro.alpha || 0) * toRad,
                hasAccel: Boolean(event.accelerationIncludingGravity),
                hasGyro: Boolean(event.rotationRate),
                timestamp: Date.now()
            });
        };
        window.addEventListener('devicemotion', this.handleMotion);

        this.handleOrientation = (event) => {
            let heading = undefined;
            if (event.webkitCompassHeading !== undefined) {
                heading = event.webkitCompassHeading * Math.PI / 180;
            } else if (event.absolute && event.alpha !== null) {
                heading = (360 - event.alpha) * Math.PI / 180;
            }
            if (heading !== undefined) {
                this.currentCompassHeading = heading;
                if (this.walker) this.walker.orientation(event, performance.now() / 1000);
            }
        };
        window.addEventListener('deviceorientationabsolute', this.handleOrientation);
        window.addEventListener('deviceorientation', this.handleOrientation);

        if ('geolocation' in navigator) {
            const gen = ++this.gnssGeneration;
            this.watchId = navigator.geolocation.watchPosition(
                (pos) => {
                    if (gen !== this.gnssGeneration || !this.isCapturing) return;
                    this.ingestGnssFix({
                        lat: pos.coords.latitude,
                        lon: pos.coords.longitude,
                        accuracy: pos.coords.accuracy,
                        speed: pos.coords.speed || 0,
                        speedKnown: Number.isFinite(pos.coords.speed),
                        bearing: pos.coords.heading || 0,
                        bearingKnown: Number.isFinite(pos.coords.heading),
                        timestamp: pos.timestamp,
                        provider: 'web'
                    });
                },
                (err) => {
                    this.lastError = err.message;
                },
                { enableHighAccuracy: true, maximumAge: 0, timeout: 4000 }
            );
        }
    }

    _stopWebFallbackListeners() {
        if (this.handleMotion) {
            window.removeEventListener('devicemotion', this.handleMotion);
            this.handleMotion = null;
        }
        if (this.handleOrientation) {
            window.removeEventListener('deviceorientationabsolute', this.handleOrientation);
            window.removeEventListener('deviceorientation', this.handleOrientation);
            this.handleOrientation = null;
        }
        if (this.watchId !== undefined && 'geolocation' in navigator) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = undefined;
        }
    }

    ingestImuSample(sample) {
        if (!this.isCapturing) return;
        const now = performance.now() / 1000;
        this.lastMotionTime = now;
        this.currentAccel = [sample.ax || 0, sample.ay || 0, sample.az || 0];
        this.currentGyro = [sample.gx || 0, sample.gy || 0, sample.gz || 0];
        if (this.powerProfile === 'idle') {
            const dynA = Math.abs(Math.hypot(this.currentAccel[0], this.currentAccel[1], this.currentAccel[2]) - 9.81);
            const gMag = Math.hypot(this.currentGyro[0], this.currentGyro[1], this.currentGyro[2]);
            if (dynA > 0.35 || gMag > 0.1) {
                this.setPowerProfile('explore');
            }
        }
        if (sample.hasAccel === false) this.hasAccelerometer = false;
        if (sample.hasGyro === false) this.hasGyroscope = false;
        if (Number.isFinite(sample.headingRad)) {
            this.currentCompassHeading = sample.headingRad;
            if (this.walker) {
                this.walker.orientation({ absolute: true, alpha: (360 - sample.headingRad * 180 / Math.PI) % 360, beta: 0, gamma: 0 }, now);
            }
        }
        if (this.walker) {
            this.walker.motion({ x: this.currentAccel[0], y: this.currentAccel[1], z: this.currentAccel[2] }, now);
        }
    }

    ingestGnssFix(fix) {
        if (!this.isCapturing || this.gnssOutageForced || !fix) return;
        if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return;
        this.lastGnssTime = performance.now() / 1000;
        this.currentGnss = {
            timestamp: fix.timestamp || Date.now(),
            lat: fix.lat,
            lon: fix.lon,
            accuracy: Number.isFinite(fix.accuracy) ? fix.accuracy : 25.0,
            speed: Number.isFinite(fix.speed) ? fix.speed : 0,
            heading: (Number.isFinite(fix.bearing) ? fix.bearing : 0) * Math.PI / 180,
            speedKnown: Boolean(fix.speedKnown),
            headingKnown: Boolean(fix.bearingKnown),
            provider: fix.provider || 'gps'
        };
    }

    setGnssOutage(disabled) {
        this.gnssOutageForced = Boolean(disabled);
        if (this.gnssOutageForced) {
            if (this.powerProfile === 'idle') this.setPowerProfile('explore');
            this.currentGnss = null;
            this.lastGnssTime = -Infinity;
            this.walker?.loseGps();
            this.ekf.setGnssDenied();
            if (this.initialized) {
                this.gnssStateMachine.state = 'DEAD_RECKONING';
                this.gnssStateMachine.timeInCurrentState = 0;
            }
        }
    }

    setPowerProfile(profile) {
        const normalized = profile === 'nav' || profile === 'idle' ? profile : 'explore';
        if (this.powerProfile === normalized) return normalized;
        this.powerProfile = normalized;
        if (this.nativePlugin && typeof this.nativePlugin.setPowerProfile === 'function') {
            this.nativePlugin.setPowerProfile({ profile: normalized }).catch(() => {});
        }
        return normalized;
    }

    setBackgroundPaused(paused) {
        this.backgroundPaused = Boolean(paused);
    }

    async runInferenceLoop() {
        if (!this.isCapturing || this.inferenceRunning) return;
        if (this.backgroundPaused && this.powerProfile !== 'nav') return;
        this._loopTick++;
        if (this.powerProfile === 'idle' && !this.gnssOutageForced && !this.walker && (this._loopTick % 3 !== 0)) {
            return;
        }
        this.inferenceRunning = true;
        try {
            if (this.walker) {
                this.processWalkingStep();
            } else {
                await this.processVehicleStep();
            }
        } finally {
            this.inferenceRunning = false;
        }
    }

    async processVehicleStep() {
        const currentTime = performance.now() / 1000.0;
        let dt = currentTime - this.lastTime;
        if (!Number.isFinite(dt) || dt <= 0 || dt > 1.0) dt = 0.1;
        this.lastTime = currentTime;

        const gnss = !this.gnssOutageForced && (currentTime - this.lastGnssTime <= 3.5) ? this.currentGnss : null;
        const gnssState = this.gnssStateMachine.update(gnss, dt);
        const hasImu = (currentTime - this.lastMotionTime <= 2.0) && this.hasAccelerometer && this.hasGyroscope;

        const hasGoodGNSS = Boolean(gnss && gnss.accuracy <= 50.0);
        const speed = hasGoodGNSS ? gnss.speed : null;

        if (hasImu) {
            this.aligner.feed(this.currentAccel, hasGoodGNSS && gnss.speedKnown ? gnss.speed : -1, currentTime);
            const alignedAccel = this.aligner.rotate(this.currentAccel);
            const alignedGyro = this.aligner.rotate(this.currentGyro);
            const filteredIMU = this.imuFilter.step([...alignedAccel, ...alignedGyro], dt);

            this.sensorBuffer.push(filteredIMU);
            this.sensorTimes.push(currentTime);
            if (this.sensorBuffer.length > this.windowSize) {
                this.sensorBuffer.shift();
                this.sensorTimes.shift();
            }
            if (this.sensorTimes.length > 1) {
                const span = currentTime - this.sensorTimes[0];
                if (span > 0) this.observedEffectiveRate = (this.sensorTimes.length - 1) / span;
            }

            if (hasGoodGNSS && !this.initialized) {
                if (!this.localMap) {
                    this.setOriginAnchor(gnss.lat, gnss.lon);
                }
                const initENU = this.toENU(gnss.lat, gnss.lon);
                this.ekf.x[0][0] = initENU[0];
                this.ekf.x[1][0] = initENU[1];
                if (gnss.headingKnown) this.ekf.x[8][0] = gnss.heading;
                this.initialized = true;
            }

            if (!this.initialized) {
                this._emit('update', {
                    status: 'waiting_for_gnss',
                    gnss_state: gnssState,
                    buffered_samples: this.sensorBuffer.length,
                    window_size: this.windowSize,
                    has_imu: hasImu
                });
                return;
            }

            this.ekf.dt = dt;
            this.ekf.predict(alignedAccel, alignedGyro, null, true);
            this.zuptActive = this.motionDetector.update(this.currentAccel, this.currentGyro, speed, dt);
            if (this.zuptActive) {
                this.ekf.updateZupt(0.01);
            }

            let aiVelocity = null;
            let aiStatus = 'INACTIVE';
            const expectedRate = this.modelContract?.sample_rate_hz || 10;
            const rateMatches = Math.abs(this.observedEffectiveRate / expectedRate - 1) <= 0.3;

            if (!this.session) {
                aiStatus = 'MODEL_UNAVAILABLE';
            } else if (this.sensorBuffer.length < this.windowSize) {
                aiStatus = 'BUFFERING';
            } else if (this.zuptActive) {
                aiStatus = 'STATIONARY_GATED';
            } else if (!rateMatches) {
                aiStatus = 'RATE_MISMATCH';
            } else {
                try {
                    const flatData = new Float32Array(this.windowSize * 6);
                    for (let i = 0; i < this.windowSize; i++) {
                        for (let j = 0; j < 6; j++) {
                            flatData[i * 6 + j] = (this.sensorBuffer[i][j] - (this.modelContract?.mean[j] || 0)) / (this.modelContract?.std[j] || 1);
                        }
                    }
                    const tensor = new ort.Tensor('float32', flatData, [1, this.windowSize, 6]);
                    const feeds = {};
                    feeds[this.session.inputNames[0]] = tensor;
                    const results = await this.session.run(feeds);
                    const v = results[this.session.outputNames[0]].data;
                    if (v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1])) {
                        const vNorth = this.modelContract?.output_order?.[0] === 'north' ? v[0] : v[1];
                        const vEast = this.modelContract?.output_order?.[0] === 'north' ? v[1] : v[0];
                        aiVelocity = [vEast, vNorth];
                        aiStatus = 'ACTIVE';
                        if (!hasGoodGNSS || this.gnssOutageForced) {
                            this.ekf._updateAiVelocity(aiVelocity);
                        }
                    }
                } catch (e) {
                    aiStatus = 'ERROR';
                }
            }

            let gnssAccepted = false;
            if (hasGoodGNSS && !this.gnssOutageForced) {
                this.gnssAvailable = true;
                this.drDuration = 0;
                this.drDistanceTraveled = 0;
                const posENU = this.toENU(gnss.lat, gnss.lon);
                const vE = gnss.speed * Math.sin(gnss.heading);
                const vN = gnss.speed * Math.cos(gnss.heading);
                if (this.lastFusedGnss !== gnss) {
                    this.ekf.updateGnss(posENU, [vE, vN]);
                    this.lastFusedGnss = gnss;
                }
                gnssAccepted = true;
                this._accumulateGnssDistance(gnss, currentTime);
            } else {
                this.gnssAvailable = false;
                this.drDuration = (this.drDuration || 0) + dt;
                this.ekf.setGnssDenied();
                const vel = this.ekf.getVelocity();
                this.drDistanceTraveled = (this.drDistanceTraveled || 0) + Math.hypot(vel[0], vel[1]) * dt;
                if (this.currentCompassHeading !== undefined) {
                    const compassSigma = Math.min(1.0, 0.3 + this.drDuration * 0.01);
                    this.ekf.updateCompass(this.currentCompassHeading, compassSigma);
                }
            }

            let pos = this.ekf.getPosition();
            let heading = this.ekf.getHeading();
            let matched = false;
            let matchConfidence = 0;
            let lateralOffset = null;
            let matchedSegment = null;
            let travelDot = 0;
            if (this.roadNetwork.segments.length > 0) {
                const match = this.mapMatcher.match(pos, heading);
                matchConfidence = match.confidence;
                if (match.confidence > 0.8) {
                    matched = true;
                    matchedSegment = match.matched_segment || null;
                    travelDot = Number.isFinite(match.travel_dot) ? match.travel_dot : 0;
                    lateralOffset = typeof match.distance_to_road === 'number' ? match.distance_to_road : null;
                    if (this.ekf.mode === 'dr') {
                        this.ekf.x[0][0] = 0.9 * this.ekf.x[0][0] + 0.1 * match.snapped_position[0];
                        this.ekf.x[1][0] = 0.9 * this.ekf.x[1][0] + 0.1 * match.snapped_position[1];
                    }
                }
            }

            pos = this.ekf.getPosition();
            const vel = this.ekf.getVelocity();
            const [estLat, estLon] = this.toLatLon(pos);
            const speedMps = Math.hypot(vel[0], vel[1]);
            const posErr = Math.sqrt(Math.max(0, this.ekf.P[0][0] + this.ekf.P[1][1]));
            const slApi = typeof XMapsSpeedLimit !== 'undefined' ? XMapsSpeedLimit : null;
            const matchedLegalLimit = (matched && matchedSegment && slApi)
                ? slApi.resolveSegmentLimit(matchedSegment, travelDot)
                : null;
            const gnssSpeedReady = Boolean(gnssAccepted && Number.isFinite(gnss?.speed) && gnss.speed >= 0 && gnss.accuracy <= 25);
            const fusedDrSpeedReady = Boolean(this.ekf.mode === 'dr' && hasImu && (Boolean(aiVelocity) || this.zuptActive) && posErr <= 25);
            const speedConfident = Boolean(!this.walking && (gnssSpeedReady || fusedDrSpeedReady));
            const limitConfident = Boolean(matched && matchConfidence >= 0.8 && posErr <= 25 && matchedLegalLimit?.valid && gnssState !== 'REACQUIRING');

            this._emit('update', {
                status: 'active',
                walking: false,
                gnss_state: gnssState,
                nav_mode: this.ekf.mode,
                gnss_available: this.gnssAvailable,
                estimated_lat: estLat,
                estimated_lon: estLon,
                speed: speedMps,
                heading: this.ekf.getHeading(),
                position_error: posErr,
                zupt_active: this.zuptActive,
                nhc_active: speedMps >= 0.5,
                motion_state: this.motionDetector.motionState,
                ai_status: aiStatus,
                ai_active: Boolean(aiVelocity),
                buffered_samples: this.sensorBuffer.length,
                window_size: this.windowSize,
                map_matched: matched,
                map_match_confidence: matchConfidence,
                lateral_offset: lateralOffset,
                matched_road_name: matchedSegment ? matchedSegment.name : '',
                matched_legal_limit: matchedLegalLimit,
                speed_confident: speedConfident,
                limit_confident: limitConfident,
                has_imu: hasImu,
                gnss_accuracy: gnssAccepted ? gnss.accuracy : null,
                dr_distance: gnssAccepted ? 0 : (this.drDistanceTraveled || 0),
                low_confidence: !this.gnssAvailable && posErr > 45.0
            });
            return;
        }

        if (hasGoodGNSS && !this.gnssOutageForced) {
            if (!this.localMap && !this.initialized) this.setOriginAnchor(gnss.lat, gnss.lon);
            this.initialized = true;
            this.gnssAvailable = true;
            let matchedSegment = null;
            let matched = false;
            let matchConfidence = 0;
            let travelDot = 0;
            if (this.roadNetwork.segments.length > 0 && this.localMap) {
                const pos = this.localMap.toENU(gnss.lat, gnss.lon);
                const match = this.mapMatcher.match(pos, gnss.headingKnown ? gnss.heading : null);
                matchConfidence = match.confidence;
                if (match.confidence > 0.8) {
                    matched = true;
                    matchedSegment = match.matched_segment || null;
                    travelDot = Number.isFinite(match.travel_dot) ? match.travel_dot : 0;
                }
            }
            const slApi = typeof XMapsSpeedLimit !== 'undefined' ? XMapsSpeedLimit : null;
            const matchedLegalLimit = (matched && matchedSegment && slApi)
                ? slApi.resolveSegmentLimit(matchedSegment, travelDot)
                : null;
            const speedConfident = Boolean(Number.isFinite(gnss.speed) && gnss.speed >= 0 && gnss.accuracy <= 25);
            const limitConfident = Boolean(matched && matchConfidence >= 0.8 && gnss.accuracy <= 25 && matchedLegalLimit?.valid && gnssState !== 'REACQUIRING');
            this._emit('update', {
                status: 'active',
                walking: false,
                gnss_state: gnssState,
                nav_mode: 'gnss_only',
                gnss_available: true,
                estimated_lat: gnss.lat,
                estimated_lon: gnss.lon,
                speed: gnss.speed,
                heading: gnss.headingKnown ? gnss.heading : undefined,
                position_error: gnss.accuracy,
                zupt_active: false,
                nhc_active: false,
                map_matched: matched,
                map_match_confidence: matchConfidence,
                matched_road_name: matchedSegment ? matchedSegment.name : '',
                matched_legal_limit: matchedLegalLimit,
                speed_confident: speedConfident,
                limit_confident: limitConfident,
                ai_status: 'NO_IMU',
                ai_active: false,
                has_imu: false,
                low_confidence: false
            });
        } else {
            this._emit('update', {
                status: this.initialized ? 'limited' : 'waiting_for_gnss',
                gnss_state: gnssState,
                nav_mode: 'unavailable',
                gnss_available: false,
                has_imu: hasImu,
                low_confidence: true
            });
        }
    }

    _accumulateGnssDistance(gnss, currentTime) {
        const prev = this.lastGnssSample;
        this.lastGnssSample = { lat: gnss.lat, lon: gnss.lon, t: currentTime };
        if (!prev || currentTime - prev.t > 10) return;
        if (this.localMap && (currentTime - this.lastGnssAcceptTime) <= 2.0) {
            const a = this.localMap.toENU(prev.lat, prev.lon);
            const b = this.localMap.toENU(gnss.lat, gnss.lon);
            this.gnssDistance += Math.hypot(b[0] - a[0], b[1] - a[1]);
        }
        this.lastGnssAcceptTime = currentTime;
    }

    getTraveledDistance() {
        return (this.gnssDistance || 0) + (this.gnssAvailable ? 0 : (this.drDistanceTraveled || 0));
    }

    processWalkingStep() {
        const now = performance.now() / 1000;
        const walker = this.walker;
        const fix = !this.gnssOutageForced && (now - this.lastGnssTime <= 3.5) ? this.currentGnss : null;
        if (fix) {
            if (!this.localMap && !walker.position) this.setOriginAnchor(fix.lat, fix.lon);
            walker.fix(this.toENU(fix.lat, fix.lon), fix, now);
        }
        if (!fix || !walker.hasGps(now)) walker.loseGps();

        const gnssState = this.gnssStateMachine.update(fix, 0.1);
        if (!walker.position) {
            this._emit('update', {
                status: 'waiting_for_gnss',
                walking: true,
                gnss_state: gnssState
            });
            return;
        }
        this.initialized = true;
        this.gnssAvailable = walker.hasGps(now);
        const [lat, lon] = this.toLatLon(walker.position);
        const sensorsReady = walker.hasHeading(now) && (now - walker.lastMotion <= 1.5);
        this._emit('update', {
            status: 'active',
            walking: true,
            gnss_state: walker.mode === 'dr' ? 'DEAD_RECKONING' : (walker.mode === 'reacq' ? 'REACQUIRING' : gnssState),
            nav_mode: walker.mode,
            gnss_available: this.gnssAvailable,
            estimated_lat: lat,
            estimated_lon: lon,
            speed: walker.speed(now),
            heading: walker.hasHeading(now) || this.gnssAvailable ? walker.heading : null,
            position_error: this.gnssAvailable ? walker.accuracy : 15.0,
            steps: walker.steps,
            motion_state: walker.hasGps(now) ? 'MOVING' : 'WALKING',
            has_imu: sensorsReady,
            low_confidence: !this.gnssAvailable && !sensorsReady
        });
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { GnssStateMachine, VehicleMotionDetector, XMapsNavEngine };
} else if (typeof window !== 'undefined') {
    window.GnssStateMachine = GnssStateMachine;
    window.VehicleMotionDetector = VehicleMotionDetector;
    window.XMapsNavEngine = XMapsNavEngine;
}
