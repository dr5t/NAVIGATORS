(() => {
    const mapStore = new XMapsMapStore(50 * 1024 * 1024);
    const router = new NavigatorsRouter();
    let engine = null;
    let map = null;
    let baseLayer = null;
    let vectorGroup = null;
    let coverageGroup = null;
    let userMarker = null;
    let destMarker = null;
    let categoryGroup = null;
    let routeLines = [];
    let stopMarkers = [];
    let tripRouteGroup = null;
    let trafficGroup = null;
    let speechController = null;

    const state = {
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        layerMode: 'standard',
        themeMode: 'auto',
        resolvedTheme: 'light',
        themeReason: 'system',
        activeTab: 'explore',
        uiMode: 'explore',
        pickTarget: 'destination',
        assignAnchorRole: null,
        savedFilter: 'all',
        savedSearchQuery: '',
        savedSortBy: 'recent',
        activeCollectionId: null,
        pendingImportPreview: null,
        renameTargetId: null,
        selectingOnMap: false,
        navFollowCamera: true,
        voiceEnabled: true,
        units: 'metric',
        stepLength: 0.7,
        navMode: 'driving',
        routePrefs: window.XMapsRoutePrefs
            ? window.XMapsRoutePrefs.normalize(null)
            : { preference: 'fastest', avoidTolls: false, avoidHighways: false, avoidFerries: false, avoidMode: 'strict' },
        speedPrefs: window.XMapsSpeedLimit
            ? window.XMapsSpeedLimit.normalizeSpeedPrefs(null)
            : { enabled: true, audioAlert: true, toleranceKmh: 5 },
        vehicleProfile: window.XMapsVehicleEnergy
            ? window.XMapsVehicleEnergy.normalizeVehicleProfile(null)
            : { fuelType: 'petrol', currency: 'INR', fuelPricePerUnit: 105, efficiencyKmPerUnit: 15, batteryCapacityKwh: 40, currentSocPct: 80, minArrivalSocPct: 15, connectorType: 'any' },
        trafficConfig: window.XMapsTrafficService
            ? window.XMapsTrafficService.normalizeTrafficConfig(null)
            : { enabled: false, endpointUrl: '', apiKey: '' },
        fasterRouteCandidate: null,
        lastNavSpeechAt: -Infinity,
        routeCalcSeq: 0,
        routeWarnings: [],
        selectedDest: null,
        selectedOrigin: null,
        stops: [],
        activeStopIdx: 0,
        optimizeStops: false,
        editingStopIdx: null,
        routes: [],
        selectedRouteIdx: 0,
        activeRoute: null,
        currentStepIdx: 0,
        lastSpokenStep: -1,
        selectedRadius: 2000,
        dlAbortController: null,
        activeDownloadRegionId: null,
        showCoverageOverlay: true,
        offlinePickCenter: null,
        offlineRenameId: null,
        pendingOfflineConfirm: null,
        activeRegionId: null,
        activeLocalMap: null,
        tripSession: null,
        tripPeriod: 'daily',
        tripQuery: '',
        tripDateFilter: 'all',
        expandedTripId: null,
        pendingTripsConfirm: null,
        cachedTrips: [],
        voiceLang: 'en-IN',
        appLangPref: 'auto',
        appLang: 'en',
        ttsVoices: [],
        pendingVoiceEndConfirm: false,
        lastFix: null,
        lastEstimate: null,
        lastBannerState: 'STANDBY',
        activeCategory: null,
        capabilities: null,
        permissionStatus: null,
        storageStats: null,
        gpsProviderEnabled: true,
        lastNotifySyncAt: 0,
        lastNotifyMode: '',
        nav: null
    };

    const isHidden = () => typeof document !== 'undefined' && document.hidden === true;

    const VOICE_PREF_KEY = 'xmaps_voice_pref';
    const voicePrefs = loadVoicePrefs();
    const voice = new VoiceCoach();
    const overspeedMonitor = window.XMapsSpeedLimit ? new window.XMapsSpeedLimit.OverspeedMonitor() : null;
    let lastSpeedHudKey = '';
    let lastCoverageKey = '';
    let lastVectorKey = '';
    let vectorRenderer = null;
    let lastGnssPillKey = '';
    let lastAiPillKey = '';
    let lastBannerKey = '';
    let lastDiagKey = '';
    let lastPuckLat = NaN;
    let lastPuckLon = NaN;
    let lastNavStepKey = '';
    let lastNavMetricsKey = '';
    let lastNavProgressPct = -1;

    const $ = (id) => document.getElementById(id);

    function getSystemPrefersDark() {
        try {
            return typeof window.matchMedia === 'function'
                ? Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches)
                : null;
        } catch (e) {
            return null;
        }
    }

    function getThemeCoordinates() {
        if (state.lastFix && Number.isFinite(state.lastFix.lat) && Number.isFinite(state.lastFix.lon)) {
            return state.lastFix;
        }
        return { lat: null, lon: null };
    }

    let lastSyncedThemeMode = '';
    function syncThemeControls() {
        if (lastSyncedThemeMode === state.themeMode) return;
        lastSyncedThemeMode = state.themeMode;
        const sel = $('setting-theme');
        if (sel) sel.value = state.themeMode;
        if (typeof document.querySelectorAll === 'function') {
            document.querySelectorAll('.theme-option').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.themeMode === state.themeMode);
            });
        }
    }

    function resolveAndApplyTheme(force = false) {
        const coords = getThemeCoordinates();
        const themeApi = window.XMapsTheme;
        const sysDark = getSystemPrefersDark();
        const result = themeApi
            ? themeApi.resolveTheme({
                mode: state.themeMode,
                now: new Date(),
                lat: coords.lat,
                lon: coords.lon,
                systemPrefersDark: sysDark
            })
            : {
                mode: state.themeMode === 'dark' || state.themeMode === 'light' ? state.themeMode : 'auto',
                resolved: state.themeMode === 'dark' ? 'dark' : 'light',
                reason: state.themeMode === 'auto' ? 'system' : 'manual'
            };
        const changed = force || state.resolvedTheme !== result.resolved;
        state.themeMode = result.mode;
        state.resolvedTheme = result.resolved;
        state.themeReason = result.reason;
        if (changed) {
            const isDark = result.resolved === 'dark';
            const rootEl = document.documentElement;
            if (rootEl && rootEl.dataset) rootEl.dataset.theme = result.resolved;
            const meta = $('meta-theme-color');
            if (meta && typeof meta.setAttribute === 'function') {
                meta.setAttribute('content', isDark ? '#15191E' : '#FFFFFF');
            }
            if (window.XMapsSystemUi && typeof window.XMapsSystemUi.setDarkTheme === 'function') {
                try { window.XMapsSystemUi.setDarkTheme(isDark); } catch (e) {}
            }
            updateRoutePolylineColors();
            if (vectorGroup) drawOfflineVectorOverlay();
        }
        syncThemeControls();
        return result;
    }

    function updateRoutePolylineColors() {
        const isDark = state.resolvedTheme === 'dark';
        routeLines.forEach((line, idx) => {
            if (!line || typeof line.setStyle !== 'function') return;
            const selected = idx === state.selectedRouteIdx;
            line.setStyle({
                color: selected ? (isDark ? '#8AB4F8' : '#1A73E8') : (isDark ? '#6B7280' : '#9AA0A6'),
                weight: selected ? 6 : 4,
                opacity: selected ? 0.92 : 0.7
            });
            if (selected && typeof line.bringToFront === 'function') line.bringToFront();
        });
    }

    function setThemeMode(mode) {
        const themeApi = window.XMapsTheme;
        state.themeMode = themeApi ? themeApi.normalizeMode(mode) : (['auto', 'light', 'dark'].includes(mode) ? mode : 'auto');
        saveSettings();
        return resolveAndApplyTheme(true);
    }

    window.xmapsTheme = {
        setMode: setThemeMode,
        getState: () => ({ mode: state.themeMode, resolved: state.resolvedTheme, reason: state.themeReason })
    };

    function syncRoutePrefControls() {
        const p = state.routePrefs;
        const setToggle = (id, active) => {
            const el = $(id);
            if (!el) return;
            el.classList.toggle('active', Boolean(active));
            if (typeof el.setAttribute === 'function') el.setAttribute('aria-pressed', active ? 'true' : 'false');
        };
        setToggle('pref-fastest', p.preference === 'fastest');
        setToggle('pref-shortest', p.preference === 'shortest');
        setToggle('pref-avoid-tolls', p.avoidTolls);
        setToggle('pref-avoid-highways', p.avoidHighways);
        setToggle('pref-avoid-ferries', p.avoidFerries);
        setToggle('pref-avoid-strict', p.avoidMode === 'strict');
        const strictBtn = $('pref-avoid-strict');
        if (strictBtn) strictBtn.textContent = p.avoidMode === 'strict' ? 'Strict Avoid' : 'Prefer Avoid';
        const isWalking = state.navMode === 'walking';
        if ($('pref-avoid-tolls')) $('pref-avoid-tolls').disabled = isWalking;
        if ($('pref-avoid-highways')) $('pref-avoid-highways').disabled = isWalking;
    }

    function updateRoutePrefs(patch, recalculate = true) {
        const next = { ...state.routePrefs, ...(patch || {}) };
        state.routePrefs = window.XMapsRoutePrefs
            ? window.XMapsRoutePrefs.normalize(next)
            : {
                preference: next.preference === 'shortest' ? 'shortest' : 'fastest',
                avoidTolls: Boolean(next.avoidTolls),
                avoidHighways: Boolean(next.avoidHighways),
                avoidFerries: Boolean(next.avoidFerries),
                avoidMode: next.avoidMode === 'penalty' ? 'penalty' : 'strict'
            };
        saveSettings();
        syncRoutePrefControls();
        if (recalculate && state.uiMode === 'route' && state.selectedDest && getCurrentOrigin()) {
            computeRoutes();
        }
        return state.routePrefs;
    }

    window.xmapsRoutePrefs = {
        get: () => ({ ...state.routePrefs }),
        set: (patch, recalc = true) => updateRoutePrefs(patch, recalc)
    };

    function syncSpeedPrefControls() {
        const sp = state.speedPrefs;
        if ($('setting-overspeed-visual')) $('setting-overspeed-visual').checked = Boolean(sp.enabled);
        if ($('setting-overspeed-audio')) $('setting-overspeed-audio').checked = Boolean(sp.audioAlert);
        if ($('setting-overspeed-tolerance')) $('setting-overspeed-tolerance').value = String(sp.toleranceKmh);
    }

    function updateSpeedPrefs(patch) {
        const next = { ...state.speedPrefs, ...(patch || {}) };
        state.speedPrefs = window.XMapsSpeedLimit
            ? window.XMapsSpeedLimit.normalizeSpeedPrefs(next)
            : { enabled: next.enabled !== false, audioAlert: next.audioAlert !== false, toleranceKmh: Number(next.toleranceKmh) || 5 };
        saveSettings();
        syncSpeedPrefControls();
        if (overspeedMonitor) overspeedMonitor.reset();
        lastSpeedHudKey = '';
        return state.speedPrefs;
    }

    function updateSpeedLimitHud(speedMps, distToManeuver) {
        const badge = $('nav-speed-limit-badge');
        const valEl = $('nav-speed-limit-val');
        const unitEl = $('nav-speed-limit-unit');
        if (!badge || !valEl || !unitEl) return;

        const payload = state.lastEstimate
            ? { ...state.lastEstimate, speed: Number.isFinite(speedMps) ? speedMps : state.lastEstimate.speed }
            : null;
        const slApi = window.XMapsSpeedLimit;
        const telemetry = slApi
            ? slApi.resolveActiveTelemetry({ enginePayload: payload, navMode: state.navMode, units: state.units })
            : { isVehicle: state.navMode !== 'walking', limitStatus: 'unavailable', limitValid: false, limitDisplayValue: '--', limitDisplayUnit: state.units === 'imperial' ? 'mph' : 'km/h' };

        const nowMs = Date.now();
        const alert = overspeedMonitor
            ? overspeedMonitor.evaluate({
                telemetry,
                prefs: state.speedPrefs,
                nowMs,
                muted: !state.voiceEnabled,
                distToManeuver,
                lastNavSpeechAt: state.lastNavSpeechAt
            })
            : { visualWarning: false, speakText: null };

        const hideSign = !telemetry.isVehicle;
        const unavailable = !telemetry.limitValid;
        const key = `${hideSign ? 1 : 0}|${telemetry.limitDisplayValue}|${telemetry.limitDisplayUnit}|${unavailable ? 1 : 0}|${alert.visualWarning ? 1 : 0}`;
        if (key !== lastSpeedHudKey) {
            lastSpeedHudKey = key;
            badge.classList.toggle('hidden', hideSign);
            badge.classList.toggle('unavailable', unavailable);
            badge.classList.toggle('overspeed', Boolean(alert.visualWarning));
            valEl.textContent = telemetry.limitDisplayValue;
            unitEl.textContent = telemetry.limitDisplayUnit;
        }
        if (alert.speakText) {
            speakText(alert.speakText);
        }
    }

    window.xmapsSpeedHud = {
        getPrefs: () => ({ ...state.speedPrefs }),
        setPrefs: updateSpeedPrefs
    };

    function loadSettings() {
        try {
            const raw = JSON.parse(localStorage.getItem('xmaps_prefs') || '{}');
            if (raw.units === 'imperial' || raw.units === 'metric') state.units = raw.units;
            if (typeof raw.voiceEnabled === 'boolean') state.voiceEnabled = raw.voiceEnabled;
            if (Number.isFinite(raw.stepLength)) state.stepLength = Math.min(1.1, Math.max(0.4, raw.stepLength));
            if (raw.themeMode !== undefined) {
                state.themeMode = window.XMapsTheme
                    ? window.XMapsTheme.normalizeMode(raw.themeMode)
                    : (['auto', 'light', 'dark'].includes(raw.themeMode) ? raw.themeMode : 'auto');
            }
            if (raw.routePrefs) {
                state.routePrefs = window.XMapsRoutePrefs
                    ? window.XMapsRoutePrefs.normalize(raw.routePrefs)
                    : { ...state.routePrefs, ...raw.routePrefs };
            }
            if (raw.speedPrefs) {
                state.speedPrefs = window.XMapsSpeedLimit
                    ? window.XMapsSpeedLimit.normalizeSpeedPrefs(raw.speedPrefs)
                    : { ...state.speedPrefs, ...raw.speedPrefs };
            }
            if (raw.vehicleProfile && window.XMapsVehicleEnergy) {
                state.vehicleProfile = window.XMapsVehicleEnergy.normalizeVehicleProfile(raw.vehicleProfile);
            }
            if (raw.trafficConfig && window.XMapsTrafficService) {
                state.trafficConfig = window.XMapsTrafficService.normalizeTrafficConfig(raw.trafficConfig);
            }
            if (raw.voiceLang && window.XMapsVoiceCommands) {
                state.voiceLang = window.XMapsVoiceCommands.normalizeLanguage(raw.voiceLang);
            }
            if (raw.appLangPref && window.XMapsI18n) {
                state.appLangPref = window.XMapsI18n.normalizePreference(raw.appLangPref);
            }
        } catch (e) {
        }
        state.appLang = window.XMapsI18n
            ? window.XMapsI18n.resolveUiLanguage(state.appLangPref)
            : 'en';
        if ($('setting-app-lang')) $('setting-app-lang').value = state.appLangPref;
        if (!rawLoadedHasVoiceLang(state.appLangPref) && window.XMapsI18n) {
            state.voiceLang = window.XMapsI18n.toBcp47(state.appLang);
        }
        $('setting-units').value = state.units;
        $('setting-voice').checked = state.voiceEnabled;
        $('setting-step-length').value = state.stepLength.toFixed(2);
        if ($('voice-lang-select')) $('voice-lang-select').value = state.voiceLang;
        if (window.XMapsI18n && typeof document !== 'undefined') {
            window.XMapsI18n.applyTranslations(document, state.appLang);
        }
        updateVoiceIcons();
        syncRoutePrefControls();
        syncSpeedPrefControls();
        syncVehicleProfileControls();
        syncTrafficControls();
        resolveAndApplyTheme(true);
    }

    function rawLoadedHasVoiceLang(pref) {
        try {
            const raw = JSON.parse(localStorage.getItem('xmaps_prefs') || '{}');
            return Boolean(raw.voiceLang) && pref === 'auto';
        } catch {
            return false;
        }
    }

    function saveSettings() {
        localStorage.setItem('xmaps_prefs', JSON.stringify({
            units: state.units,
            voiceEnabled: state.voiceEnabled,
            stepLength: state.stepLength,
            themeMode: state.themeMode,
            routePrefs: state.routePrefs,
            speedPrefs: state.speedPrefs,
            vehicleProfile: state.vehicleProfile,
            trafficConfig: state.trafficConfig,
            voiceLang: state.voiceLang,
            appLangPref: state.appLangPref
        }));
    }

    function syncTrafficControls() {
        const tc = state.trafficConfig || { enabled: false, endpointUrl: '', apiKey: '' };
        if ($('setting-traffic-enabled')) $('setting-traffic-enabled').checked = Boolean(tc.enabled);
        if ($('setting-traffic-endpoint')) $('setting-traffic-endpoint').value = tc.endpointUrl || '';
        if ($('setting-traffic-apikey')) $('setting-traffic-apikey').value = tc.apiKey || '';
    }

    function updateTrafficConfig(patch = {}) {
        const ts = window.XMapsTrafficService;
        const merged = { ...(state.trafficConfig || {}), ...(patch || {}) };
        state.trafficConfig = ts ? ts.normalizeTrafficConfig(merged) : merged;
        syncTrafficControls();
        saveSettings();
        if (state.uiMode === 'route' && state.routes.length) refreshTrafficForRoutes();
    }

    function syncVehicleProfileControls() {
        const p = state.vehicleProfile;
        if (!p) return;
        if ($('setting-fuel-type')) $('setting-fuel-type').value = p.fuelType;
        if ($('setting-currency')) $('setting-currency').value = p.currency;
        if ($('setting-efficiency')) $('setting-efficiency').value = String(p.efficiencyKmPerUnit);
        if ($('setting-fuel-price')) $('setting-fuel-price').value = String(p.fuelPricePerUnit);
        if ($('setting-ev-battery')) $('setting-ev-battery').value = String(p.batteryCapacityKwh);
        if ($('setting-ev-soc')) $('setting-ev-soc').value = String(p.currentSocPct);
        if ($('setting-ev-min-soc')) $('setting-ev-min-soc').value = String(p.minArrivalSocPct);
        if ($('setting-ev-connector')) $('setting-ev-connector').value = p.connectorType;
        if ($('ev-profile-fields')) $('ev-profile-fields').classList.toggle('hidden', p.fuelType !== 'electric');
    }

    function updateVehicleProfile(patch = {}) {
        const ve = window.XMapsVehicleEnergy;
        const prevType = state.vehicleProfile?.fuelType;
        const merged = { ...(state.vehicleProfile || {}), ...(patch || {}) };
        if (patch && patch.fuelType && patch.fuelType !== prevType && ve) {
            if (patch.fuelPricePerUnit === undefined) merged.fuelPricePerUnit = ve.DEFAULT_PRICES[patch.fuelType];
            if (patch.efficiencyKmPerUnit === undefined) merged.efficiencyKmPerUnit = ve.DEFAULT_EFFICIENCY[patch.fuelType];
        }
        state.vehicleProfile = ve ? ve.normalizeVehicleProfile(merged) : merged;
        syncVehicleProfileControls();
        saveSettings();
        if (state.uiMode === 'route' && state.routes.length) {
            renderRouteEnergySummary();
        }
    }

    async function applyAppLanguage(pref, persist = true) {
        const i18n = window.XMapsI18n;
        state.appLangPref = i18n ? i18n.normalizePreference(pref) : (pref || 'auto');
        state.appLang = i18n ? i18n.resolveUiLanguage(state.appLangPref) : (state.appLangPref === 'hi' ? 'hi' : 'en');
        state.voiceLang = i18n ? i18n.toBcp47(state.appLang) : (state.appLang === 'hi' ? 'hi-IN' : 'en-IN');
        if ($('setting-app-lang')) $('setting-app-lang').value = state.appLangPref;
        if ($('voice-lang-select')) $('voice-lang-select').value = state.voiceLang;
        if (i18n && typeof document !== 'undefined') i18n.applyTranslations(document, state.appLang);
        lastNavStepKey = '';
        if (persist) saveSettings();
        if (window.Capacitor?.Plugins?.XMapsTts) await selectVoice(true);
    }

    window.xmapsI18n = {
        setLanguage: (pref) => applyAppLanguage(pref, true),
        getLanguage: () => ({ pref: state.appLangPref, resolved: state.appLang }),
        t: (key, params) => (window.XMapsI18n ? window.XMapsI18n.t(key, params, state.appLang) : key),
        listVoices: () => [...state.ttsVoices],
        previewTts: () => {
            const phrase = window.XMapsI18n
                ? window.XMapsI18n.t('voice_preview_phrase', {}, state.appLang)
                : 'X MAPS voice guidance ready';
            speakText(phrase, true);
            return phrase;
        }
    };

    function showToast(msg, ms = 2600) {
        $('toast').textContent = msg;
        $('toast').classList.remove('hidden');
        clearTimeout(showToast._timer);
        showToast._timer = setTimeout(() => $('toast').classList.add('hidden'), ms);
    }

    function setRerouting(visible) {
        $('nav-rerouting').classList.toggle('hidden', !visible);
    }

    function formatDistance(meters) {
        if (!Number.isFinite(meters) || meters < 0) return '--';
        if (state.units === 'imperial') {
            const feet = meters * 3.28084;
            if (feet < 1000) return `${Math.round(feet)} ft`;
            return `${(meters / 1609.344).toFixed(1)} mi`;
        }
        if (meters < 1000) return `${Math.round(meters)} m`;
        return `${(meters / 1000).toFixed(1)} km`;
    }

    function formatDuration(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '--';
        const mins = Math.max(1, Math.round(seconds / 60));
        if (mins < 60) return `${mins} min`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m ? `${h} hr ${m} min` : `${h} hr`;
    }

    function formatBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }

    function haversineMeters(lat1, lon1, lat2, lon2) {
        const R = 6371000;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function buildCachedTileLayer(mode) {
        const urlTpl = mode === 'terrain'
            ? 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png'
            : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
        const attr = mode === 'terrain'
            ? '&copy; OpenTopoMap (CC-BY-SA)'
            : '&copy; OpenStreetMap contributors';

        const CachedLayer = L.TileLayer.extend({
            createTile(coords, done) {
                const tile = document.createElement('img');
                tile.alt = '';
                tile.setAttribute('role', 'presentation');
                const key = `${mode}:${coords.z}:${coords.x}:${coords.y}`;
                const remoteUrl = this.getTileUrl(coords);
                mapStore.getTile(key).then(async (cachedBlob) => {
                    if (cachedBlob) {
                        const objUrl = URL.createObjectURL(cachedBlob);
                        tile.onload = () => { URL.revokeObjectURL(objUrl); done(null, tile); };
                        tile.onerror = () => { URL.revokeObjectURL(objUrl); done(null, tile); };
                        tile.src = objUrl;
                        return;
                    }
                    if (!state.online) {
                        tile.style.background = state.resolvedTheme === 'dark' ? '#101418' : '#E8ECEF';
                        done(null, tile);
                        return;
                    }
                    try {
                        const resp = await fetch(remoteUrl);
                        if (!resp.ok) throw new Error('tile fetch error');
                        const blob = await resp.blob();
                        mapStore.putTile(key, blob);
                        const objUrl = URL.createObjectURL(blob);
                        tile.onload = () => { URL.revokeObjectURL(objUrl); done(null, tile); };
                        tile.onerror = () => { URL.revokeObjectURL(objUrl); done(null, tile); };
                        tile.src = objUrl;
                    } catch (e) {
                        tile.style.background = state.resolvedTheme === 'dark' ? '#101418' : '#E8ECEF';
                        done(null, tile);
                    }
                });
                return tile;
            }
        });

        return new CachedLayer(urlTpl, { maxZoom: 19, attribution: attr });
    }

    function applyMapLayer(mode) {
        state.layerMode = mode;
        if (baseLayer && map.hasLayer(baseLayer)) {
            map.removeLayer(baseLayer);
            baseLayer = null;
        }
        if (mode !== 'vector') {
            baseLayer = buildCachedTileLayer(mode).addTo(map);
        }
        drawOfflineVectorOverlay();
        document.querySelectorAll('.layer-option').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.layer === mode);
        });
    }

    function drawOfflineVectorOverlay() {
        if (!map) return;
        const lm = state.activeLocalMap;
        const shouldShow = Boolean(lm && lm.data && Array.isArray(lm.data.roads) && lm.data.roads.length && (state.layerMode === 'vector' || !state.online));
        if (!shouldShow) {
            lastVectorKey = '';
            if (vectorGroup) {
                map.removeLayer(vectorGroup);
                vectorGroup = null;
            }
            return;
        }
        const vectorColor = state.resolvedTheme === 'dark' ? '#4B5563' : '#5F6368';
        const key = `${state.activeRegionId || ''}:${lm.data.roads.length}:${vectorColor}:${state.layerMode}`;
        if (key !== lastVectorKey || !vectorGroup) {
            lastVectorKey = key;
            if (vectorGroup) {
                map.removeLayer(vectorGroup);
                vectorGroup = null;
            }
            if (!vectorRenderer) vectorRenderer = L.canvas({ padding: 0.5 });
            const segments = [];
            for (let i = 0; i < lm.data.roads.length; i++) {
                const pts = lm.data.roads[i]?.points;
                if (Array.isArray(pts) && pts.length >= 2) {
                    segments.push(pts.map(p => lm.toLatLon(p)));
                }
            }
            if (segments.length) {
                const poly = L.polyline(segments, {
                    renderer: vectorRenderer,
                    color: vectorColor,
                    weight: 2.5,
                    opacity: 0.85
                });
                vectorGroup = L.featureGroup([poly]).addTo(map);
            }
        }
        if (vectorGroup) {
            if (state.layerMode === 'vector') vectorGroup.bringToFront();
            else vectorGroup.bringToBack();
        }
    }

    async function drawOfflineCoverageOverlay(regionsOverride = null) {
        if (!map) return;
        if (!state.showCoverageOverlay) {
            lastCoverageKey = 'off';
            if (coverageGroup) {
                map.removeLayer(coverageGroup);
                coverageGroup = null;
            }
            return;
        }
        const regions = Array.isArray(regionsOverride) ? regionsOverride : await mapStore.listRegions();
        const key = regions.map(r => `${r.id}:${r.status || 'ready'}:${mapStore.isRegionProtected(r.id) ? 1 : 0}:${(r.bbox || []).join(',')}`).join('|');
        if (key === lastCoverageKey && coverageGroup) return;
        lastCoverageKey = key;
        if (coverageGroup) {
            map.removeLayer(coverageGroup);
            coverageGroup = null;
        }
        const boxes = [];
        regions.forEach(reg => {
            const b = reg?.bbox;
            if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) return;
            const isReady = !reg.status || reg.status === 'ready';
            const isProtected = mapStore.isRegionProtected(reg.id);
            const color = isProtected ? '#1E8E3E' : (isReady ? '#1A73E8' : '#EA4335');
            const opts = {
                color,
                weight: isProtected ? 2.5 : 2,
                opacity: isReady ? 0.75 : 0.65,
                fillColor: color,
                fillOpacity: isProtected ? 0.12 : (isReady ? 0.08 : 0.04),
                dashArray: isReady ? null : '5 5'
            };
            const shape = typeof L.rectangle === 'function'
                ? L.rectangle([[b[0], b[1]], [b[2], b[3]]], opts)
                : L.polyline([[b[0], b[1]], [b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]]], opts);
            if (shape && typeof shape.on === 'function') {
                shape.on('click', () => {
                    if (isReady && reg.data) {
                        activateLocalRegion(reg, true);
                        showToast(`Loaded ${reg.name}`);
                    } else {
                        showToast(`${reg.name}: ${reg.status || 'incomplete'}`);
                    }
                });
            }
            if (shape) boxes.push(shape);
        });
        if (boxes.length) {
            coverageGroup = L.featureGroup(boxes).addTo(map);
        }
    }

    function initMap() {
        map = L.map('map', {
            zoomControl: false,
            attributionControl: true,
            center: [28.6139, 77.2090],
            zoom: 14
        });
        if (map.attributionControl && typeof map.attributionControl.setPrefix === 'function') {
            map.attributionControl.setPrefix('Leaflet');
        }
        applyMapLayer('standard');
        drawOfflineCoverageOverlay();

        map.on('click', (e) => {
            $('layers-sheet').classList.add('hidden');
            if (state.uiMode === 'nav') return;
            const { lat, lng } = e.latlng;
            if (state.selectingOnMap) {
                state.selectingOnMap = false;
                if (state.pickTarget === 'origin') {
                    state.selectedOrigin = { name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lon: lng };
                    openRouteSelection(false);
                } else if (state.pickTarget === 'stop') {
                    applyPickedStop({ name: `Stop (${lat.toFixed(4)}, ${lng.toFixed(4)})`, address: 'Map selection', lat, lon: lng });
                } else if (state.pickTarget === 'offline_center') {
                    state.pickTarget = 'destination';
                    state.offlinePickCenter = { lat, lon: lng };
                    $('offline-modal').classList.remove('hidden');
                    refreshOfflineModal();
                    showToast(`Selected center ${lat.toFixed(4)}, ${lng.toFixed(4)}`);
                } else {
                    setDestination(lat, lng, `Pin (${lat.toFixed(4)}, ${lng.toFixed(4)})`, 'Dropped pin');
                }
                return;
            }
            if (state.uiMode === 'route') return;
            setDestination(lat, lng, `Pin (${lat.toFixed(4)}, ${lng.toFixed(4)})`, 'Dropped pin');
        });

        map.on('dragstart', () => {
            if (state.uiMode === 'nav') {
                state.navFollowCamera = false;
                $('btn-nav-recenter').classList.remove('hidden');
            }
        });
    }

    function updateNetworkBadge(isOnline) {
        state.online = Boolean(isOnline);
        const pill = $('pill-net');
        const txt = $('pill-net-text');
        pill.classList.toggle('net-online', state.online);
        pill.classList.toggle('net-offline', !state.online);
        txt.textContent = state.online ? 'Online' : 'Offline';
        $('offline-net-warning').classList.toggle('hidden', state.online);
        drawOfflineVectorOverlay();
    }

    function cameraTarget() {
        const fix = state.lastFix;
        if (!fix) return null;
        const app = state.nav && state.nav.appearance;
        if (app && Array.isArray(app.snapped) && Number.isFinite(app.snapped[0]) && Number.isFinite(app.snapped[1])) {
            return { lat: app.snapped[0], lon: app.snapped[1] };
        }
        return app && Number.isFinite(app.lat) && Number.isFinite(app.lon)
            ? { lat: app.lat, lon: app.lon }
            : fix;
    }

    function followCamera(target) {
        if (state.uiMode === 'nav' && state.navFollowCamera && target && map) {
            map.panTo([target.lat, target.lon], { animate: true, duration: 0.35 });
        }
    }

    function updateUserPuck(lat, lon, headingRad, gnssState, positionError) {
        if (!map || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const deg = Number.isFinite(headingRad) ? Math.round((headingRad * 180 / Math.PI) * 0.5) * 2 : 0;
        const isDr = gnssState === 'DEAD_RECKONING' || gnssState === 'GNSS_DEGRADED' || gnssState === 'REACQUIRING';
        const accuracy = Number.isFinite(positionError) ? Math.round(Math.min(500, Math.max(8, positionError)) / 4) * 4 : 0;
        const html = `<div class="user-puck-wrap"><div class="user-puck-dot ${isDr ? 'dr' : ''}" style="transform:rotate(${deg}deg)"><div class="user-puck-heading"></div></div>${isDr ? `<div class="user-puck-uncertainty" style="width:${accuracy}px;height:${accuracy}px"></div><div class="user-puck-uncertainty-label">±${accuracy} m</div>` : ''}</div>`;

        if (!userMarker) {
            lastPuckLat = lat;
            lastPuckLon = lon;
            const icon = L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] });
            userMarker = L.marker([lat, lon], { icon, interactive: false, keyboard: false, zIndexOffset: 900 }).addTo(map);
            userMarker._xmapsHtml = html;
            map.setView([lat, lon], Math.max(map.getZoom(), 16));
        } else {
            if (Math.abs(lat - lastPuckLat) >= 3e-6 || Math.abs(lon - lastPuckLon) >= 3e-6) {
                lastPuckLat = lat;
                lastPuckLon = lon;
                userMarker.setLatLng([lat, lon]);
            }
            if (userMarker._xmapsHtml !== html) {
                userMarker._xmapsHtml = html;
                userMarker.setIcon(L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] }));
            }
        }
    }

    function renderStatusBanner(gnssState, payload) {
        let mode = 'hidden';
        let titleText = '';
        let detailText = '';
        if (payload && !payload.has_imu && (gnssState === 'DEAD_RECKONING' || gnssState === 'GNSS_DEGRADED')) {
            mode = 'no_imu';
            titleText = 'GNSS Unavailable — Dead Reckoning Limited';
            detailText = 'Device IMU sensors unavailable';
        } else if (gnssState === 'DEAD_RECKONING') {
            mode = payload?.ai_active ? 'dr_ai' : 'dr_ekf';
            titleText = 'Dead Reckoning Active';
            detailText = payload?.ai_active
                ? 'GNSS unavailable · AI + EKF velocity fusion'
                : 'GNSS unavailable · Inertial EKF prediction';
        } else if (gnssState === 'REACQUIRING') {
            mode = 'reacq';
            titleText = 'Reacquiring GNSS';
            detailText = 'Validating satellite consistency before lock';
        } else if (gnssState === 'GNSS_DEGRADED') {
            mode = 'degraded';
            titleText = 'Weak GNSS Signal';
            detailText = 'Blending GPS with inertial prediction';
        }

        const key = `${mode}|${titleText}|${detailText}`;
        if (key !== lastBannerKey) {
            lastBannerKey = key;
            const banner = $('status-banner');
            if (mode === 'hidden') {
                banner.classList.add('hidden');
            } else {
                banner.classList.remove('hidden');
                banner.classList.toggle('reacquiring', mode === 'reacq');
                $('status-banner-title').textContent = titleText;
                $('status-banner-detail').textContent = detailText;
            }
        }
        if (mode !== 'no_imu') {
            if (gnssState === 'NORMAL' && state.lastBannerState === 'REACQUIRING') {
                showToast('GNSS signal restored');
            }
            state.lastBannerState = gnssState;
        }
    }

    function syncDiagnostics(payload) {
        if (!payload) return;
        const gState = payload.gnss_state || 'STANDBY';
        const navMode = payload.nav_mode || payload.status || 'standby';
        const aiStr = payload.ai_status || (engine?.session ? 'READY' : 'FALLBACK');
        const imuStr = payload.has_imu === false ? 'Missing / Denied' : 'Active (10 Hz)';
        const zuptStr = `${payload.zupt_active ? 'ZUPT' : 'Moving'} · ${payload.map_matched ? 'Map-Matched' : 'Free'}`;
        const key = `${gState}|${navMode}|${aiStr}|${imuStr}|${zuptStr}`;
        if (key === lastDiagKey) return;
        lastDiagKey = key;
        $('diag-gnss-state').textContent = gState;
        $('diag-nav-mode').textContent = navMode;
        $('diag-ai-status').textContent = aiStr;
        $('diag-imu-status').textContent = imuStr;
        $('diag-zupt-map').textContent = zuptStr;
    }

    function formatPositioningLabel(payload) {
        if (!state.gpsProviderEnabled || (state.nav && state.nav.interrupted)) return 'Navigation Interrupted';
        if (state.nav && state.nav.stalePosition) return 'Position Uncertain';
        const gState = payload?.gnss_state || 'STANDBY';
        if (gState === 'NORMAL') return 'GPS Active';
        if (gState === 'GNSS_DEGRADED') return 'Weak GPS';
        if (gState === 'DEAD_RECKONING') return (payload?.low_confidence || payload?.has_imu === false) ? 'Position Uncertain' : 'Dead Reckoning';
        if (gState === 'REACQUIRING') return 'Reacquiring GNSS';
        return 'Position Uncertain';
    }

    function syncBackgroundNotification(stepIdx, distToManeuver, remDist, remDur, payload, force = false) {
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        if (!plugin?.updateNavigationNotification || !state.nav || !state.activeRoute) return;
        const modeLabel = formatPositioningLabel(payload);
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!force && modeLabel === state.lastNotifyMode && now - state.lastNotifySyncAt < 950) return;
        state.lastNotifySyncAt = now;
        state.lastNotifyMode = modeLabel;
        const step = state.activeRoute.steps?.[stepIdx];
        const maneuver = step ? step.instruction : 'Continue along route';
        const maneuverDistance = step && step.type === 'arrive' ? 'Arrive' : formatDistance(distToManeuver);
        plugin.updateNavigationNotification({
            maneuver,
            maneuverDistance,
            remainingDistance: formatDistance(remDist),
            remainingTime: formatDuration(remDur),
            positioningMode: modeLabel,
            destination: state.selectedDest?.name || '',
            muted: !state.voiceEnabled
        }).catch(() => {});
    }

    let lastAutoThemeCheckAt = 0;
    function handleEngineUpdate(payload) {
        if (!payload) return;
        state.lastEstimate = payload;
        if (state.themeMode === 'auto') {
            const nowMs = Date.now();
            if (nowMs - lastAutoThemeCheckAt >= 30000) {
                lastAutoThemeCheckAt = nowMs;
                resolveAndApplyTheme(false);
            }
        }
        const gState = payload.gnss_state || 'STANDBY';

        let pillCls = 'state-standby';
        let pillLabel = payload.status === 'waiting_for_gnss' ? 'Searching GPS' : 'GPS Standby';
        if (gState === 'NORMAL') {
            pillCls = 'state-normal';
            pillLabel = 'GPS Lock';
        } else if (gState === 'DEAD_RECKONING' || gState === 'GNSS_DEGRADED') {
            pillCls = 'state-dr';
            pillLabel = gState === 'DEAD_RECKONING' ? 'Dead Reckoning' : 'Weak GPS';
        } else if (gState === 'REACQUIRING') {
            pillCls = 'state-reacq';
            pillLabel = 'Reacquiring';
        }
        const gnssKey = `${pillCls}|${pillLabel}`;
        if (gnssKey !== lastGnssPillKey) {
            lastGnssPillKey = gnssKey;
            const pill = $('pill-gnss');
            pill.className = `micro-pill ${pillCls}`;
            $('pill-gnss-text').textContent = pillLabel;
        }

        let aiReady = false;
        let aiLabel = engine && engine.session ? 'AI Ready' : 'AI Fallback';
        if (payload.ai_active) {
            aiReady = true;
            aiLabel = 'AI Active';
        } else if (payload.ai_status === 'ONNX_READY' || payload.ai_status === 'BUFFERING' || payload.ai_status === 'STANDBY_GNSS') {
            aiReady = true;
            aiLabel = payload.ai_status === 'BUFFERING'
                ? `AI ${payload.buffered_samples || 0}/${payload.window_size || 200}`
                : 'AI Ready';
        } else if (payload.ai_status === 'NO_IMU') {
            aiLabel = 'No IMU';
        }
        const aiKey = `${aiReady ? 1 : 0}|${aiLabel}`;
        if (aiKey !== lastAiPillKey) {
            lastAiPillKey = aiKey;
            $('pill-ai').classList.toggle('ai-ready', aiReady);
            $('pill-ai-text').textContent = aiLabel;
        }

        const settingsEl = $('settings-modal');
        if (settingsEl && !settingsEl.classList.contains('hidden')) {
            syncDiagnostics(payload);
        }

        renderStatusBanner(gState, payload);

        const gnssOutage = gState === 'DEAD_RECKONING' || gState === 'GNSS_DEGRADED' || gState === 'REACQUIRING';
        if (engine) {
            const desiredProfile = (state.uiMode === 'nav' || gnssOutage)
                ? 'nav'
                : (payload.motion_state === 'STATIONARY' && gState === 'NORMAL' ? 'idle' : 'explore');
            engine.setPowerProfile(desiredProfile);
        }

        if (Number.isFinite(payload.estimated_lat) && Number.isFinite(payload.estimated_lon)) {
            state.lastFix = { lat: payload.estimated_lat, lon: payload.estimated_lon };
            if (!isHidden()) {
                updateUserPuck(payload.estimated_lat, payload.estimated_lon, payload.heading, gState, payload.position_error);
                if (!state.activeLocalMap) {
                    loadMatchingOfflineRegion(payload.estimated_lat, payload.estimated_lon);
                }
            } else if (!state.activeLocalMap) {
                loadMatchingOfflineRegion(payload.estimated_lat, payload.estimated_lon);
            }
            if (state.uiMode === 'nav' && state.nav) {
                recordActiveTripTelemetry(payload);
                updateActiveNavigationProgress(payload);
            }
        } else if (state.uiMode === 'nav' && state.nav && state.activeRoute) {
            const summary = RouteProgress.summary(state.nav.index, state.nav.appearance, state.navMode);
            syncBackgroundNotification(summary.maneuverIdx, summary.distToManeuver, summary.remaining, summary.remainingDuration, payload, true);
        }
    }

    function syncProtectedRegions(regionsList = null) {
        if (state.uiMode !== 'nav') {
            mapStore.setProtectedRegions([]);
            return [];
        }
        const ids = new Set();
        if (state.activeRegionId) ids.add(state.activeRegionId);
        const navPoints = [];
        if (state.lastFix && Number.isFinite(state.lastFix.lat) && Number.isFinite(state.lastFix.lon)) {
            navPoints.push(state.lastFix);
        }
        if (Array.isArray(state.stops)) {
            state.stops.slice(state.activeStopIdx || 0).forEach(s => {
                if (s && Number.isFinite(s.lat) && Number.isFinite(s.lon)) navPoints.push(s);
            });
        }
        if (state.selectedDest && Number.isFinite(state.selectedDest.lat) && Number.isFinite(state.selectedDest.lon)) {
            navPoints.push(state.selectedDest);
        }
        if (Array.isArray(regionsList)) {
            regionsList.forEach(reg => {
                if (!reg || reg.status !== 'ready' || !Array.isArray(reg.bbox) || reg.bbox.length !== 4) return;
                const [s, w, n, e] = reg.bbox;
                if (navPoints.some(pt => pt.lat >= s && pt.lat <= n && pt.lon >= w && pt.lon <= e)) {
                    ids.add(reg.id);
                }
            });
        }
        const result = Array.from(ids);
        mapStore.setProtectedRegions(result);
        return result;
    }

    async function loadMatchingOfflineRegion(lat, lon) {
        const regions = await mapStore.listRegions({ validOnly: true });
        for (const reg of regions) {
            if (!reg.data || !reg.bbox) continue;
            const [s, w, n, e] = reg.bbox;
            if (lat >= s && lat <= n && lon >= w && lon <= e) {
                if (state.activeRegionId !== reg.id) {
                    activateLocalRegion(reg, false);
                }
                return;
            }
        }
    }

    function activateLocalRegion(regionRecord, centerMap = true) {
        try {
            if (mapStore.validateRegionRecord) {
                const check = mapStore.validateRegionRecord(regionRecord);
                if (!check.valid) {
                    showToast('Offline region is incomplete or corrupted');
                    return null;
                }
            }
            const lm = new LocalMap(regionRecord.data);
            state.activeLocalMap = lm;
            state.activeRegionId = regionRecord.id || null;
            syncProtectedRegions([regionRecord]);
            if (engine) engine.setLocalMap(lm);
            drawOfflineVectorOverlay();
            if (centerMap && map) lm.centerView(map);
            return lm;
        } catch (e) {
            showToast('Failed to load offline region');
            return null;
        }
    }

    async function ensureLocalMapForPoints(points) {
        const pts = (points || []).filter(p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon));
        if (!pts.length) return state.activeLocalMap;
        if (state.activeLocalMap && pts.every(p => state.activeLocalMap.contains(p.lat, p.lon))) {
            return state.activeLocalMap;
        }
        const regions = await mapStore.listRegions({ validOnly: true });
        for (const reg of regions) {
            if (!reg?.data?.roads?.length) continue;
            try {
                const lm = new LocalMap(reg.data);
                if (pts.every(p => lm.contains(p.lat, p.lon))) {
                    return activateLocalRegion(reg, false);
                }
            } catch {
            }
        }
        if (pts.length > 1) {
            for (const reg of regions) {
                if (!reg?.data?.roads?.length) continue;
                try {
                    const lm = new LocalMap(reg.data);
                    if (lm.contains(pts[0].lat, pts[0].lon)) {
                        return activateLocalRegion(reg, false);
                    }
                } catch {
                }
            }
        }
        return state.activeLocalMap;
    }

    async function checkPermissionsAndCapabilities() {
        const card = $('permission-card');
        const btnAllow = $('btn-grant-location');
        const btnSettings = $('btn-open-app-settings');
        const plugin = window.Capacitor?.Plugins?.XMapsNative;

        if (plugin) {
            try {
                const caps = await plugin.getCapabilities();
                state.capabilities = caps;
                updateNetworkBadge(caps.online);
                state.storageStats = caps.storage;
                const perm = caps.permission;
                state.permissionStatus = perm;

                if (perm && perm.status === 'denied') {
                    card.classList.remove('hidden');
                    btnAllow.classList.remove('hidden');
                    btnSettings.classList.remove('hidden');
                    $('permission-title').textContent = 'Location Access Needed';
                    $('permission-desc').textContent = 'Allow precise location to lock onto your road and start navigation.';
                } else if (perm && perm.status === 'approximate') {
                    card.classList.remove('hidden');
                    btnAllow.classList.remove('hidden');
                    btnSettings.classList.remove('hidden');
                    $('permission-title').textContent = 'Approximate Location Active';
                    $('permission-desc').textContent = 'Enable Precise Location for accurate turn-by-turn and map matching.';
                } else {
                    card.classList.add('hidden');
                }
            } catch (e) {
            }
        } else {
            card.classList.add('hidden');
        }
    }

    function setDestination(lat, lon, name, subtitle = 'Dropped pin') {
        state.selectedDest = {
            name: name || `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
            address: subtitle,
            lat,
            lon
        };
        if (destMarker) map.removeLayer(destMarker);
        destMarker = L.marker([lat, lon], { interactive: false, keyboard: false }).addTo(map);
        map.panTo([lat, lon], { animate: true });

        $('dest-title').textContent = state.selectedDest.name;
        $('dest-subtitle').textContent = subtitle;
        const origin = getCurrentOrigin();
        const dist = origin ? haversineMeters(origin.lat, origin.lon, lat, lon) : NaN;
        $('dest-distance').textContent = Number.isFinite(dist) ? `${formatDistance(dist)} away` : 'Selected point';
        const coordStr = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
        $('dest-coords').textContent = coordStr;
        $('dest-expanded-coords').textContent = coordStr;

        const coveredNow = Boolean(state.activeLocalMap && state.activeLocalMap.contains(lat, lon));
        $('dest-offline-coverage').textContent = coveredNow ? 'Covered by offline map' : 'Not downloaded';
        if (!coveredNow) {
            ensureLocalMapForPoints([{ lat, lon }]).then(lm => {
                if (state.selectedDest && state.selectedDest.lat === lat && state.selectedDest.lon === lon && lm && lm.contains(lat, lon)) {
                    $('dest-offline-coverage').textContent = 'Covered by offline map';
                }
            }).catch(() => {});
        }

        updateSavedPlaceButton();
        if (state.assignAnchorRole === 'home' || state.assignAnchorRole === 'work') {
            const role = state.assignAnchorRole;
            state.assignAnchorRole = null;
            assignCurrentDestinationAs(role);
        }
        setUiMode('destination');
        setSheetHeight('peek');
    }

    window.setDestination = setDestination;

    function updateSavedPlaceButton() {
        if (!state.selectedDest) return;
        const saved = mapStore.isPlaceSaved(state.selectedDest.lat, state.selectedDest.lon);
        const btn = $('btn-dest-save');
        btn.textContent = saved ? 'Saved' : 'Save';
        btn.classList.toggle('saved', saved);
        const btnFav = $('btn-dest-fav');
        if (btnFav) {
            const fav = mapStore.isPlaceFavourite(state.selectedDest.lat, state.selectedDest.lon);
            btnFav.textContent = fav ? 'Favourited ★' : 'Favourite';
            btnFav.classList.toggle('saved', fav);
        }
        const home = mapStore.getHome();
        const work = mapStore.getWork();
        const key = mapStore._coordKey(state.selectedDest.lat, state.selectedDest.lon);
        const btnHome = $('btn-dest-home');
        const btnWork = $('btn-dest-work');
        if (btnHome) {
            const isHome = Boolean(home && home.key === key);
            btnHome.textContent = isHome ? 'Home ✓' : 'Set Home';
            btnHome.classList.toggle('saved', isHome);
        }
        if (btnWork) {
            const isWork = Boolean(work && work.key === key);
            btnWork.textContent = isWork ? 'Work ✓' : 'Set Work';
            btnWork.classList.toggle('saved', isWork);
        }
    }

    function updateAnchorShortcuts() {
        const home = mapStore.getHome();
        const work = mapStore.getWork();
        const homeLabel = $('shortcut-home-label');
        const workLabel = $('shortcut-work-label');
        if (homeLabel) homeLabel.textContent = home ? `Home · ${home.name}` : 'Set Home';
        if (workLabel) workLabel.textContent = work ? `Work · ${work.name}` : 'Set Work';
    }

    function assignCurrentDestinationAs(role) {
        if (!state.selectedDest) return null;
        let saved;
        try { saved = mapStore.setAnchorPlace(role, state.selectedDest); }
        catch (error) { showToast(error.message || 'Could not save location'); return null; }
        updateSavedPlaceButton();
        updateAnchorShortcuts();
        showToast(`${role === 'home' ? 'Home' : 'Work'} saved`);
        return saved;
    }

    async function navigateToAnchor(role) {
        const place = mapStore.getAnchorPlace(role);
        const label = role === 'home' ? 'Home' : 'Work';
        if (!place) {
            state.assignAnchorRole = role;
            state.pickTarget = 'destination';
            updateAnchorShortcuts();
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
            showToast(`Search or choose ${label} on map`);
            return false;
        }
        $('search-modal').classList.add('hidden');
        $('saved-modal').classList.add('hidden');
        if (state.pickTarget === 'stop') {
            applyPickedStop({ ...place, address: place.address || label });
            return true;
        }
        if (state.uiMode === 'route' && state.pickTarget === 'origin') {
            state.selectedOrigin = place;
            await openRouteSelection(true);
            return true;
        }
        setDestination(place.lat, place.lon, place.name, place.address || label);
        const origin = getCurrentOrigin();
        if (origin) {
            await openRouteSelection(true);
        } else {
            showToast(`${label} selected · Waiting for GPS to route`);
        }
        return true;
    }

    function setUiMode(mode) {
        state.uiMode = mode;
        if (engine) {
            engine.setPowerProfile(mode === 'nav' ? 'nav' : 'explore');
        }
        if (mode === 'nav') {
            syncProtectedRegions();
            mapStore.listRegions({ validOnly: true }).then(syncProtectedRegions).catch(() => {});
        } else {
            syncProtectedRegions();
        }
        document.body.classList.remove('mode-explore', 'mode-route', 'mode-nav', 'has-sheet');
        document.body.classList.add(`mode-${mode === 'destination' ? 'explore' : mode}`);

        $('top-search-bar').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('route-top-card').classList.toggle('hidden', mode !== 'route');
        $('nav-maneuver-banner').classList.toggle('hidden', mode !== 'nav');
        $('destination-sheet').classList.toggle('hidden', mode !== 'destination');
        $('route-sheet').classList.toggle('hidden', mode !== 'route');
        $('active-nav-bar').classList.toggle('hidden', mode !== 'nav');
        $('bottom-nav').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('bottom-fabs').classList.toggle('hidden', mode === 'destination' || mode === 'route' || mode === 'nav');
        $('map-controls').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('btn-nav-recenter').classList.toggle('hidden', mode !== 'nav' || state.navFollowCamera);

        if (mode === 'destination') {
            document.body.classList.add('has-sheet');
        }
        if (mode !== 'route' && mode !== 'nav') {
            clearRouteLines();
        }
        syncAndroidAutoState();
    }

    function setSheetHeight(snap) {
        const sheet = $('destination-sheet');
        const expanded = $('dest-expanded-info');
        if (snap === 'full') {
            sheet.style.transform = 'translateY(0px)';
            expanded.classList.remove('hidden');
        } else {
            sheet.style.transform = 'translateY(0px)';
            expanded.classList.toggle('hidden', snap === 'peek');
        }
    }

    function bindDraggableSheet() {
        const handle = $('sheet-drag-handle');
        const sheet = $('destination-sheet');
        let startY = 0;
        let currentDelta = 0;
        let dragging = false;

        handle.addEventListener('pointerdown', (e) => {
            dragging = true;
            startY = e.clientY;
            currentDelta = 0;
            sheet.style.transition = 'none';
            handle.setPointerCapture(e.pointerId);
        });

        handle.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            currentDelta = e.clientY - startY;
            if (currentDelta > 0) {
                sheet.style.transform = `translateY(${Math.min(currentDelta, 220)}px)`;
            } else {
                sheet.style.transform = `translateY(${Math.max(currentDelta, -40)}px)`;
            }
        });

        handle.addEventListener('pointerup', () => {
            if (!dragging) return;
            dragging = false;
            sheet.style.transition = 'transform 0.2s ease';
            if (currentDelta > 110) {
                setUiMode('explore');
            } else if (currentDelta < -45) {
                setSheetHeight('full');
            } else {
                setSheetHeight('half');
            }
        });
    }

    function getCurrentOrigin() {
        if (state.selectedOrigin) return state.selectedOrigin;
        if (state.lastFix) return { name: 'Your location', lat: state.lastFix.lat, lon: state.lastFix.lon };
        if (map) {
            const c = map.getCenter();
            return { name: 'Map center', lat: c.lat, lon: c.lng };
        }
        return null;
    }

    async function openRouteSelection(recalculate = true) {
        const origin = getCurrentOrigin();
        const dest = state.selectedDest;
        $('btn-pick-origin').textContent = origin ? origin.name : 'Your location';
        $('btn-pick-dest').textContent = dest ? dest.name : 'Choose destination';
        renderRouteStopsList();
        setUiMode('route');

        if (!origin || !dest || !recalculate) {
            $('route-status-text').textContent = dest ? 'Tap a route or switch travel mode' : 'Choose a destination to route';
            return;
        }
        mapStore.recordRecentDestination(dest);
        await computeRoutes();
    }

    function applyPickedStop(item) {
        const idx = state.editingStopIdx;
        state.editingStopIdx = null;
        state.pickTarget = 'destination';
        if (Number.isInteger(idx) && idx >= 0 && idx < state.stops.length) {
            editIntermediateStop(idx, item);
            showToast(`Updated stop: ${item.name}`);
        } else {
            const added = addIntermediateStop(item);
            if (added) showToast(`Added stop: ${added.name}`);
        }
        renderRouteStopsList();
        if (state.selectedDest && getCurrentOrigin()) {
            openRouteSelection(true);
        } else {
            openRouteSelection(false);
        }
    }

    function renderRouteStopsList() {
        const list = $('route-stops-list');
        if (!list) return;
        list.innerHTML = '';
        const upSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
        const dnSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>';
        const delSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        state.stops.forEach((stop, idx) => {
            const row = document.createElement('div');
            row.className = 'route-stop-row';
            row.innerHTML = `
                <span class="stop-dot">${idx + 1}</span>
                <button type="button" class="route-input-btn btn-stop-edit"></button>
                <div class="route-stop-actions">
                    <button type="button" class="mini-icon-btn btn-stop-up" aria-label="Move stop up">${upSvg}</button>
                    <button type="button" class="mini-icon-btn btn-stop-down" aria-label="Move stop down">${dnSvg}</button>
                    <button type="button" class="mini-icon-btn btn-stop-del" aria-label="Remove stop">${delSvg}</button>
                </div>
            `;
            row.querySelector('.btn-stop-edit').textContent = stop.name;
            row.querySelector('.btn-stop-edit').addEventListener('click', () => {
                state.pickTarget = 'stop';
                state.editingStopIdx = idx;
                $('btn-use-my-location').classList.add('hidden');
                updateAnchorShortcuts();
                $('search-modal').classList.remove('hidden');
                renderDefaultSearchLists();
            });
            row.querySelector('.btn-stop-up').addEventListener('click', () => {
                if (moveIntermediateStop(idx, idx - 1)) openRouteSelection(Boolean(state.selectedDest));
            });
            row.querySelector('.btn-stop-down').addEventListener('click', () => {
                if (moveIntermediateStop(idx, idx + 1)) openRouteSelection(Boolean(state.selectedDest));
            });
            row.querySelector('.btn-stop-del').addEventListener('click', () => {
                if (removeIntermediateStop(idx)) {
                    showToast('Stop removed');
                    openRouteSelection(Boolean(state.selectedDest));
                }
            });
            list.appendChild(row);
        });
        const optBtn = $('btn-optimize-stops');
        if (optBtn) {
            optBtn.classList.toggle('hidden', state.stops.length < 2);
            optBtn.classList.toggle('active', Boolean(state.optimizeStops));
            if (typeof optBtn.setAttribute === 'function') optBtn.setAttribute('aria-pressed', state.optimizeStops ? 'true' : 'false');
        }
        const addBtn = $('btn-add-stop');
        if (addBtn) addBtn.disabled = state.stops.length >= 8;
    }

    function clearRouteLines() {
        for (const line of routeLines) {
            if (map && map.hasLayer(line)) map.removeLayer(line);
        }
        routeLines = [];
        for (const m of stopMarkers) {
            if (map && map.hasLayer(m)) map.removeLayer(m);
        }
        stopMarkers = [];
        clearTrafficOverlay();
    }

    function clearTrafficOverlay() {
        if (trafficGroup && map) {
            map.removeLayer(trafficGroup);
            trafficGroup = null;
        }
        state.fasterRouteCandidate = null;
        if ($('traffic-faster-bar')) $('traffic-faster-bar').classList.add('hidden');
    }

    async function refreshTrafficForRoutes() {
        clearTrafficOverlay();
        const ts = window.XMapsTrafficService;
        const banner = $('route-traffic-banner');
        const chosen = state.routes[state.selectedRouteIdx] || state.routes[0];
        if (!ts || !chosen || state.navMode === 'walking') {
            if (banner) banner.classList.add('hidden');
            return null;
        }
        const res = await ts.fetchRouteTrafficOverlay({
            coords: chosen.coordinates,
            config: state.trafficConfig,
            isOnline: state.online
        }).catch(() => ({ available: false, reason: 'Traffic check failed; using baseline route.', segments: [] }));
        if (!res.available) {
            if (banner) {
                banner.textContent = res.reason;
                banner.classList.toggle('hidden', !state.trafficConfig?.enabled);
            }
            return res;
        }
        if (banner) {
            banner.textContent = res.totalDelaySec > 0
                ? `${res.reason} (+${formatDuration(res.totalDelaySec)} congestion delay)`
                : res.reason;
            banner.classList.remove('hidden');
        }
        if (map && res.segments.length) {
            const polylines = res.segments.map(s => L.polyline(s.coords, { color: s.color, weight: 5, opacity: 0.9 }));
            trafficGroup = L.featureGroup(polylines).addTo(map);
        }
        if (res.totalDelaySec > 0 && state.routes.length > 1) {
            state.routes[state.selectedRouteIdx] = {
                ...chosen,
                trafficDuration_s: (chosen.duration_s || 0) + res.totalDelaySec
            };
            const faster = ts.pickFasterTrafficRoute(state.routes, state.selectedRouteIdx);
            if (faster && $('traffic-faster-bar')) {
                state.fasterRouteCandidate = faster.routeIndex;
                if ($('traffic-faster-text')) {
                    $('traffic-faster-text').textContent = `Faster route available (saves ~${formatDuration(faster.savedSec)})`;
                }
                $('traffic-faster-bar').classList.remove('hidden');
            }
        }
        return res;
    }

    window.xmapsTraffic = {
        getConfig: () => ({ ...state.trafficConfig }),
        setConfig: updateTrafficConfig,
        refresh: refreshTrafficForRoutes
    };

    async function computeRoutes() {
        const origin = getCurrentOrigin();
        const dest = state.selectedDest;
        if (!origin || !dest) return;

        let pendingStops = getRemainingStops();
        if (state.optimizeStops && pendingStops.length >= 2) {
            const optimized = NavigatorsRouter.optimizeStopOrder(origin, pendingStops, dest);
            const prefix = state.stops.slice(0, state.activeStopIdx);
            state.stops = [...prefix, ...optimized];
            pendingStops = optimized;
            persistStopsDraftState();
            renderRouteStopsList();
        }

        const calcSeq = ++state.routeCalcSeq;
        const waypoints = [origin, ...pendingStops, dest];
        $('route-status-text').textContent = state.online
            ? (pendingStops.length ? `Finding ${pendingStops.length + 1}-leg route...` : 'Finding routes...')
            : 'Computing offline A* route...';
        const warnEl = $('route-pref-warning');
        if (warnEl) {
            warnEl.textContent = '';
            warnEl.classList.add('hidden');
        }
        $('route-alternatives-list').innerHTML = '';
        $('btn-start-navigation').disabled = true;
        clearRouteLines();

        try {
            const localMap = await ensureLocalMapForPoints(waypoints);
            const routeOpts = {
                mode: state.navMode,
                isOnline: state.online,
                forceOffline: !state.online,
                routePrefs: state.routePrefs
            };
            const result = waypoints.length > 2
                ? await router.routeMultiStop(waypoints, localMap, routeOpts)
                : await router.route(origin.lat, origin.lon, dest.lat, dest.lon, localMap, routeOpts);
            if (calcSeq !== state.routeCalcSeq) return;
            if (!result || !result.success) {
                const offlineDefault = 'Offline: download a map region covering this origin and destination to route offline.';
                const useSpecificOfflineErr = !state.online && result?.error && !/downloaded regions only/i.test(result.error);
                throw new Error(!state.online
                    ? (useSpecificOfflineErr ? result.error : offlineDefault)
                    : (result?.error || 'No route found for current coverage'));
            }
            state.routes = Array.isArray(result.routes) && result.routes.length ? result.routes : [result];
            state.selectedRouteIdx = 0;
            state.routeWarnings = Array.isArray(result.warnings) ? result.warnings : [];

            const activeEta = formatDuration(state.routes[0].duration_s);
            if (state.navMode === 'driving') $('drive-tab-eta').textContent = `(${activeEta})`;
            else $('walk-tab-eta').textContent = `(${activeEta})`;

            renderRouteOptions();
            renderRouteEnergySummary();
            drawRoutePolylines();
            fitRouteBounds(state.routes[0].coordinates);
            refreshTrafficForRoutes();
            $('btn-start-navigation').disabled = false;
            const legCount = state.routes[0].legs?.length || 1;
            const prefixText = state.routes[0].source === 'osrm_online' ? 'Online road route ready' : 'Offline A* road route ready';
            const altCountText = state.routes.length > 1 ? ` · ${state.routes.length} options` : ' · 1 option';
            $('route-status-text').textContent = legCount > 1 ? `${prefixText} (${legCount} legs)${altCountText}` : `${prefixText}${altCountText}`;
            if (warnEl && state.routeWarnings.length) {
                warnEl.textContent = state.routeWarnings[0];
                warnEl.classList.remove('hidden');
            }

            await mapStore.saveActiveRoute({
                origin,
                destination: dest,
                stops: mapStore.normalizeStopList(state.stops),
                activeStopIdx: state.activeStopIdx,
                optimizeStops: state.optimizeStops,
                routePrefs: state.routePrefs,
                mode: state.navMode,
                routes: state.routes.map(({ _index, ...rest }) => rest),
                selectedRouteIdx: state.selectedRouteIdx,
                route: state.routes[state.selectedRouteIdx]
            });
        } catch (err) {
            if (calcSeq !== state.routeCalcSeq) return;
            $('route-status-text').textContent = err.message || 'No route found for current coverage';
            showToast($('route-status-text').textContent);
        }
    }

    function selectRouteOption(idx) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= state.routes.length || idx === state.selectedRouteIdx) return;
        state.selectedRouteIdx = idx;
        renderRouteOptions();
        renderRouteEnergySummary();
        if (routeLines.length === state.routes.length && typeof routeLines[0]?.setStyle === 'function') {
            updateRoutePolylineColors();
        } else {
            drawRoutePolylines();
        }
        const chosen = state.routes[idx];
        if (chosen && state.selectedDest) {
            mapStore.saveActiveRoute({
                origin: getCurrentOrigin(),
                destination: state.selectedDest,
                stops: mapStore.normalizeStopList(state.stops),
                optimizeStops: Boolean(state.optimizeStops),
                routePrefs: state.routePrefs,
                mode: state.navMode,
                routes: state.routes.map(({ _index, ...rest }) => rest),
                selectedRouteIdx: idx,
                route: chosen
            }).catch(() => {});
        }
    }

    function formatRouteDelta(candidate, primary) {
        if (!candidate || !primary || candidate === primary) return '';
        const dtMin = Math.round(((candidate.duration_s || 0) - (primary.duration_s || 0)) / 60);
        const ddM = Math.round((candidate.distance_m || 0) - (primary.distance_m || 0));
        const parts = [];
        if (dtMin !== 0) parts.push(`${dtMin > 0 ? '+' : ''}${dtMin} min`);
        if (Math.abs(ddM) >= 50) parts.push(`${ddM > 0 ? '+' : '-'}${formatDistance(Math.abs(ddM))}`);
        return parts.join(' · ');
    }

    function renderRouteOptions() {
        const container = $('route-alternatives-list');
        container.innerHTML = '';
        const primary = state.routes[0];
        state.routes.forEach((r, idx) => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = `route-alt-card ${idx === state.selectedRouteIdx ? 'selected' : ''}`;
            const prefLabel = r.preference === 'shortest' ? 'Shortest' : 'Fastest';
            const label = r.source === 'osrm_online'
                ? (idx === 0 ? `${prefLabel} route` : `Alternative ${idx}`)
                : (idx === 0 ? `Offline ${prefLabel} (A*)` : `Offline alt ${idx} (A*)`);
            const delta = idx > 0 ? formatRouteDelta(r, primary) : '';
            const viaText = r.viaSummary ? ` · ${r.viaSummary}` : '';
            const deltaText = delta ? ` · ${delta}` : '';
            const legSummary = Array.isArray(r.legs) && r.legs.length > 1
                ? ` · ${r.legs.length} legs (${r.legs.map((l, i) => `${i + 1}: ${formatDistance(l.distance_m)} / ${formatDuration(l.duration_s)}`).join(' → ')})`
                : '';
            card.innerHTML = `
                <div>
                    <div class="route-alt-title">${formatDuration(r.duration_s)}</div>
                    <div class="route-alt-sub">${label}${viaText}${deltaText} · ${r.steps?.length || 0} maneuvers${legSummary}</div>
                </div>
                <div class="dest-meta-chip">${formatDistance(r.distance_m)}</div>
            `;
            card.addEventListener('click', () => selectRouteOption(idx));
            container.appendChild(card);
        });
    }

    function renderRouteEnergySummary() {
        const banner = $('route-energy-summary');
        const evCard = $('route-ev-card');
        const ve = window.XMapsVehicleEnergy;
        const chosen = state.routes[state.selectedRouteIdx] || state.routes[0];
        if (!banner || !ve || !chosen || state.navMode === 'walking') {
            if (banner) banner.classList.add('hidden');
            if (evCard) evCard.classList.add('hidden');
            return;
        }
        const est = ve.estimateRouteEnergyAndCost(chosen.distance_m, state.vehicleProfile, state.navMode);
        if (!est.applicable) {
            banner.classList.add('hidden');
            if (evCard) evCard.classList.add('hidden');
            return;
        }
        banner.classList.remove('hidden');
        if (est.fuelType === 'electric') {
            banner.textContent = `Est. Energy: ${est.consumedUnits} kWh · Est. Cost: ${est.symbol}${est.estimatedCost} · Est. Arrival Charge: ${est.arrivalSocPct}%${est.needsChargingStop ? ' (Charging stop recommended)' : ''}`;
            if (evCard) {
                evCard.classList.remove('hidden');
                if ($('route-ev-note')) $('route-ev-note').textContent = est.uncertaintyNote;
            }
        } else {
            banner.textContent = `Est. ${est.fuelType.toUpperCase()}: ${est.consumedUnits} ${est.unitLabel} · Est. Trip Cost: ${est.symbol}${est.estimatedCost}`;
            if (evCard) evCard.classList.add('hidden');
        }
    }

    async function findEvChargersAlongRoute() {
        const ve = window.XMapsVehicleEnergy;
        const listEl = $('ev-chargers-list');
        const route = state.routes[state.selectedRouteIdx] || state.routes[0];
        if (!ve || !route || !Array.isArray(route.coordinates) || !route.coordinates.length) {
            showToast('Compute a route first');
            return [];
        }
        const rawStations = [];
        const regions = await mapStore.listRegions({ validOnly: true });
        regions.forEach(reg => {
            const pois = reg?.data?.pois || [];
            pois.forEach(poi => {
                if ((poi.category || '').toLowerCase().includes('charg') || (poi.name || '').toLowerCase().includes('ev') || (poi.name || '').toLowerCase().includes('charg')) {
                    const meta = ve.parseChargerTags(poi.tags || {});
                    rawStations.push({ name: poi.name || 'EV Charger', lat: poi.lat, lon: poi.lon, source: 'Offline Map', ...meta });
                }
            });
        });
        if (state.online) {
            const mid = route.coordinates[Math.floor(route.coordinates.length / 2)];
            try {
                const q = `[out:json][timeout:10];node["amenity"="charging_station"](around:15000,${mid[0]},${mid[1]});out body 20;`;
                const resp = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: q });
                if (resp.ok) {
                    const data = await resp.json();
                    (data.elements || []).forEach(el => {
                        if (!Number.isFinite(el.lat) || !Number.isFinite(el.lon)) return;
                        const meta = ve.parseChargerTags(el.tags || {});
                        rawStations.push({
                            name: el.tags?.name || el.tags?.operator || 'EV Charging Station',
                            lat: el.lat,
                            lon: el.lon,
                            source: 'OpenStreetMap',
                            ...meta
                        });
                    });
                }
            } catch {}
        }
        const planned = ve.planEvChargingStops({
            routeCoords: route.coordinates,
            origin: getCurrentOrigin(),
            profile: state.vehicleProfile,
            stations: rawStations
        });
        if (listEl) {
            listEl.innerHTML = '';
            listEl.classList.remove('hidden');
            if (!planned.length) {
                const empty = document.createElement('div');
                empty.className = 'empty-state';
                empty.textContent = state.online ? 'No compatible charging stations found near route.' : 'Offline: no EV charging POIs found in downloaded regions.';
                listEl.appendChild(empty);
                return [];
            }
            planned.forEach(st => {
                const card = document.createElement('div');
                card.className = 'region-card';
                const connLabel = st.connectors?.length ? st.connectors.join('/').toUpperCase() : 'Connector unspecified';
                const kwLabel = st.powerKw ? ` · ${st.powerKw} kW` : '';
                card.innerHTML = `
                    <div class="region-head">
                        <span class="region-name"></span>
                        <span class="result-badge"></span>
                    </div>
                    <div class="region-meta"><span class="ev-meta-detail"></span></div>
                    <div class="region-actions"><button class="btn-primary-sm" data-act="add-ev" type="button">Add Stop</button></div>
                `;
                card.querySelector('.result-badge').textContent = String(st.source || '');
                card.querySelector('.ev-meta-detail').textContent = `${connLabel}${kwLabel} · ${formatDistance(st.detourMeters)} off route · ${st.availabilityStatus}`;
                card.querySelector('.region-name').textContent = st.name;
                card.querySelector('[data-act="add-ev"]').addEventListener('click', () => {
                    if (addIntermediateStop({ name: st.name, lat: st.lat, lon: st.lon, address: `${connLabel}${kwLabel}` })) {
                        renderRouteStopsList();
                        if (state.selectedDest && getCurrentOrigin()) computeRoutes();
                        showToast(`Added ${st.name}`);
                    }
                });
                listEl.appendChild(card);
            });
        }
        return planned;
    }

    window.xmapsEnergy = {
        getProfile: () => ({ ...state.vehicleProfile }),
        setProfile: updateVehicleProfile,
        estimate: (distMeters) => window.XMapsVehicleEnergy ? window.XMapsVehicleEnergy.estimateRouteEnergyAndCost(distMeters, state.vehicleProfile, state.navMode) : null,
        findEvChargers: findEvChargersAlongRoute
    };

    function drawRoutePolylines() {
        clearRouteLines();
        const isDark = state.resolvedTheme === 'dark';
        state.routes.forEach((r, idx) => {
            if (!Array.isArray(r.coordinates) || !r.coordinates.length) return;
            const selected = idx === state.selectedRouteIdx;
            const line = L.polyline(r.coordinates, {
                color: selected ? (isDark ? '#8AB4F8' : '#1A73E8') : (isDark ? '#6B7280' : '#9AA0A6'),
                weight: selected ? 6 : 4,
                opacity: selected ? 0.92 : 0.7
            }).addTo(map);
            if (typeof line.on === 'function' && state.uiMode === 'route') {
                line.on('click', () => selectRouteOption(idx));
            }
            if (selected) line.bringToFront();
            routeLines.push(line);
        });
        if (map) {
            getRemainingStops().forEach((stop) => {
                const m = L.marker([stop.lat, stop.lon]).addTo(map);
                stopMarkers.push(m);
            });
        }
    }

    function fitRouteBounds(coords) {
        if (!map || !Array.isArray(coords) || coords.length < 2) return;
        map.fitBounds(L.latLngBounds(coords), { padding: [70, 180] });
    }

    function startTripSession() {
        clearRecordedTripLayer();
        const th = window.XMapsTripHistory;
        if (!th || !mapStore.getTripSettings().recordingEnabled) {
            state.tripSession = null;
            return null;
        }
        const originPlace = state.selectedOrigin
            || (state.lastFix ? { name: 'Current location', lat: state.lastFix.lat, lon: state.lastFix.lon } : { name: 'Current location', lat: null, lon: null });
        state.tripSession = th.createSession({
            mode: state.navMode,
            origin: originPlace,
            destination: state.selectedDest,
            stops: state.stops,
            initialFix: state.lastFix
        });
        return state.tripSession;
    }

    function recordActiveTripTelemetry(payload) {
        const th = window.XMapsTripHistory;
        if (!th || !state.tripSession) return;
        if (!mapStore.getTripSettings().recordingEnabled) {
            state.tripSession = null;
            return;
        }
        th.recordStep(state.tripSession, payload, Date.now());
    }

    async function finalizeActiveTrip(status) {
        const th = window.XMapsTripHistory;
        const session = state.tripSession;
        state.tripSession = null;
        if (!th || !session || !mapStore.getTripSettings().recordingEnabled) return null;
        const record = th.finalizeSession(session, { status, stops: state.stops });
        if (!record) return null;
        if (window.XMapsVehicleEnergy) {
            const est = window.XMapsVehicleEnergy.estimateRouteEnergyAndCost(record.actualDistanceMeters, state.vehicleProfile, record.mode);
            if (est.applicable) {
                record.estimatedCost = est.estimatedCost;
                record.currency = est.currency;
                record.fuelType = est.fuelType;
            }
        }
        return mapStore.saveTrip(record);
    }

    async function startTurnByTurnNavigation() {
        const chosen = state.routes[state.selectedRouteIdx];
        if (!chosen || !NavigatorsRouter.isValid(chosen, null, state.selectedDest)) {
            showToast('Selected route is invalid');
            return;
        }
        state.activeRoute = chosen;
        if (state.selectedDest) mapStore.recordRecentDestination(state.selectedDest);
        state.nav = newNavigation(chosen, null);
        startTripSession();
        voice.reset();
        if (overspeedMonitor) overspeedMonitor.reset();
        lastSpeedHudKey = '';
        setRerouting(false);
        setUiMode('nav');

        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (tts?.setMuted) {
            await tts.setMuted({ muted: !state.voiceEnabled }).catch(() => {});
        }
        if (plugin?.requestNotificationPermission) {
            await plugin.requestNotificationPermission().catch(() => {});
        }

        const engineMode = state.navMode === 'walking' ? 'walking' : 'vehicle';
        if (engine) {
            await engine.start(engineMode, state.stepLength);
        }
        const { index } = state.nav;
        const firstDist = index.maneuverAlong[0] || index.total;
        renderActiveStep(0, firstDist, index.total, chosen.duration_s, 0, 0);
        if (plugin?.startBackgroundNavigation) {
            await plugin.startBackgroundNavigation({
                maneuver: chosen.steps?.[0]?.instruction || 'Follow route',
                maneuverDistance: formatDistance(firstDist),
                remainingDistance: formatDistance(index.total),
                remainingTime: formatDuration(chosen.duration_s),
                positioningMode: formatPositioningLabel(state.lastEstimate),
                destination: state.selectedDest?.name || '',
                muted: !state.voiceEnabled
            }).catch(() => {});
        }
        speakText(chosen.steps?.[0]?.instruction ? `Start. ${chosen.steps[0].instruction}` : 'Starting navigation');
        if (state.lastFix) {
            map.setView([state.lastFix.lat, state.lastFix.lon], 17);
        }
        await mapStore.clearNavigation('last_navigation');
        await persistNavigation();
        prepareRouteCorridor();
    }

    async function exitTurnByTurnNavigation(options = {}) {
        const wasArrived = Boolean(state.nav?.arrived);
        await finalizeActiveTrip(options.tripStatus || (wasArrived ? 'completed' : 'ended'));
        state.activeRoute = null;
        state.nav = null;
        state.navFollowCamera = true;
        if (!options.keepStops) {
            state.stops = [];
            state.activeStopIdx = 0;
            mapStore.clearStopsDraft();
        }
        setRerouting(false);
        if (!options.preserveSpeech) silenceSpeech();
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        if (plugin?.stopBackgroundNavigation) {
            await plugin.stopBackgroundNavigation().catch(() => {});
        }
        await mapStore.releaseCorridors();
        await mapStore.clearNavigation('last_navigation');
        await mapStore.clearActiveRoute();
        clearRouteLines();
        if (overspeedMonitor) overspeedMonitor.reset();
        lastSpeedHudKey = '';
        updateStopNavUi();
        setUiMode('explore');
        if (engine && engine.navigationMode !== 'vehicle') {
            await engine.start('vehicle', state.stepLength);
        }
    }

    let lastStopNavUiKey = '';
    function updateStopNavUi() {
        const pending = getRemainingStops();
        const show = pending.length > 0 && state.uiMode === 'nav';
        const text = show ? ` · Stop ${state.stops.length - pending.length + 1}/${state.stops.length}: ${pending[0].name}` : '';
        const key = `${show ? 1 : 0}|${text}`;
        if (key === lastStopNavUiKey) return;
        lastStopNavUiKey = key;
        const skipBtn = $('btn-nav-skip-stop');
        if (skipBtn) skipBtn.classList.toggle('hidden', !show);
        const chip = $('nav-stop-chip');
        if (chip) {
            chip.textContent = text;
            chip.classList.toggle('hidden', !show);
        }
    }

    function currentPendingStop() {
        while (state.activeStopIdx < state.stops.length && state.stops[state.activeStopIdx]?.status !== 'pending') {
            state.activeStopIdx += 1;
        }
        return state.activeStopIdx < state.stops.length ? state.stops[state.activeStopIdx] : null;
    }

    function stopArrivalEligible(sample, stop) {
        if (!sample || !sample.gnssTrusted || !stop) return false;
        return haversineMeters(sample.lat, sample.lon, stop.lat, stop.lon) <= 35;
    }

    function advancePastCurrentStop(modeLabel = 'completed') {
        const current = currentPendingStop();
        if (!current) return null;
        current.status = modeLabel;
        state.activeStopIdx += 1;
        currentPendingStop();
        persistStopsDraftState();
        updateStopNavUi();
        return current;
    }

    async function skipCurrentStop() {
        const nav = state.nav;
        if (!nav || nav.arrived || state.uiMode !== 'nav') return false;
        const skipped = advancePastCurrentStop('skipped');
        if (!skipped) return false;
        const nextTarget = currentPendingStop() || state.selectedDest;
        const origin = state.lastFix
            ? { lat: state.lastFix.lat, lon: state.lastFix.lon, name: 'Current location' }
            : getCurrentOrigin();
        showToast(`Skipped ${skipped.name}`);
        if (overspeedMonitor) overspeedMonitor.reset();
        lastSpeedHudKey = '';
        if (nextTarget) speakText(`Skipped ${skipped.name}. Heading to ${nextTarget.name}`);
        if (origin && state.selectedDest) {
            await requestReroute(origin, { reason: 'skip_stop', silent: true });
        } else {
            await persistNavigation();
        }
        return true;
    }

    window.xmapsNavControls = {
        skipCurrentStop,
        getStopsState: () => ({ stops: [...state.stops], activeStopIdx: state.activeStopIdx })
    };

    async function releaseNavigation(saved) {
        if (saved) {
            const keep = saved.corridor && saved.corridor.key;
            await mapStore.releaseCorridors(keep);
        }
        await mapStore.clearNavigation('last_navigation');
    }

    function newNavigation(route, appearance) {
        return {
            index: RouteProgress.index(route),
            appearance: appearance || null,
            needsResync: Boolean(appearance),
            startedAt: Date.now(),
            elapsed: 0,
            routeVersion: 1,
            rerouteSeq: 0,
            lastPersistAt: 0,
            offCount: 0,
            lastRerouteAt: 0,
            rerouteTried: false,
            arrived: false,
            rerouting: false,
            corridor: null
        };
    }

    function arrive() {
        if (!state.nav || state.nav.arrived) return;
        state.nav.arrived = true;
        const msg = state.appLang === 'hi' && window.XMapsI18n
            ? window.XMapsI18n.t('arrived_dest', { dest: state.selectedDest?.name || 'गंतव्य' }, 'hi')
            : 'You have arrived at your destination';
        speakText(msg);
        showToast(state.appLang === 'hi' ? 'गंतव्य पर पहुंच गए' : 'Arrived at destination');
        exitTurnByTurnNavigation({ preserveSpeech: true, tripStatus: 'completed' });
    }

    function renderActiveStep(stepIdx, distToManeuver, remDist, remDur, speedMps, progress) {
        const route = state.activeRoute;
        if (!route) return;
        const steps = route.steps || [];
        const step = steps[stepIdx];
        const nextStep = steps[stepIdx + 1];
        const stepDistStr = step && step.type === 'arrive' ? 'Destination' : formatDistance(distToManeuver);
        const stepText = step
            ? (state.appLang === 'hi' && window.XMapsI18n ? window.XMapsI18n.translateManeuver(step, 'hi') : step.instruction)
            : (window.XMapsI18n ? window.XMapsI18n.t('follow_route', {}, state.appLang) : 'Continue along route');
        const nextText = nextStep
            ? (state.appLang === 'hi' && window.XMapsI18n ? window.XMapsI18n.translateManeuver(nextStep, 'hi') : nextStep.instruction)
            : '';
        const stepKey = `${stepIdx}:${stepText}:${nextText}:${step?.exit || ''}:${(step?.lanes || []).length}`;
        if (stepKey !== lastNavStepKey) {
            lastNavStepKey = stepKey;
            $('nav-step-instruction').textContent = stepText;
            $('nav-maneuver-icon').innerHTML = maneuverIcon(step);
            renderLaneAndExitHud(step);
            if (nextStep) {
                $('nav-next-step-strip').classList.remove('hidden');
                $('nav-next-step-text').textContent = nextText;
            } else {
                $('nav-next-step-strip').classList.add('hidden');
            }
        }

        const remTimeStr = formatDuration(remDur);
        const etaDate = new Date(Date.now() + Math.max(0, remDur) * 1000);
        const etaStr = `ETA ${String(etaDate.getHours()).padStart(2, '0')}:${String(etaDate.getMinutes()).padStart(2, '0')}`;
        const remDistStr = `${formatDistance(remDist)} left`;
        const speedText = state.lastEstimate?.gnss_available && state.lastEstimate?.gnss_accuracy > 35 ? '~' : '';
        const kmh = Math.round((speedMps || 0) * 3.6);
        const liveSpeedStr = state.units === 'imperial' ? `${speedText}${Math.round(kmh * 0.621371)} mph` : `${speedText}${kmh} km/h`;
        const gState = state.lastEstimate?.gnss_state || 'STANDBY';
        const modeBadgeStr = state.nav?.stalePosition ? 'Uncertain' : (gState === 'DEAD_RECKONING' ? 'DR + AI' : (gState === 'REACQUIRING' ? 'REACQ' : (state.online ? 'GPS' : 'Offline')));
        const metricsKey = `${stepDistStr}|${remTimeStr}|${etaStr}|${remDistStr}|${liveSpeedStr}|${modeBadgeStr}`;
        if (metricsKey !== lastNavMetricsKey) {
            lastNavMetricsKey = metricsKey;
            $('nav-step-distance').textContent = stepDistStr;
            $('nav-rem-time').textContent = remTimeStr;
            $('nav-eta-clock').textContent = etaStr;
            $('nav-rem-dist').textContent = remDistStr;
            $('nav-live-speed').textContent = liveSpeedStr;
            $('nav-mode-badge').textContent = modeBadgeStr;
        }
        const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
        if (pct !== lastNavProgressPct) {
            lastNavProgressPct = pct;
            $('nav-progress-fill').style.width = `${pct}%`;
        }
        updateStopNavUi();
        updateSpeedLimitHud(speedMps, distToManeuver);
        syncAndroidAutoState(step, nextStep, distToManeuver, remDist, remDur);
    }

    function laneArrowSvg(indication) {
        const ind = String(indication || '').toLowerCase();
        const v = 'viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"';
        if (ind.includes('uturn')) return `<svg ${v}><path d="M9 20V9a4 4 0 0 1 8 0v8"/><polyline points="14 14 17 17 20 14"/></svg>`;
        if (ind.includes('left')) return `<svg ${v}><line x1="12" y1="20" x2="12" y2="9"/><polyline points="6 14 12 8 18 14" transform="rotate(-45 12 12)"/></svg>`;
        if (ind.includes('right')) return `<svg ${v}><line x1="12" y1="20" x2="12" y2="9"/><polyline points="6 14 12 8 18 14" transform="rotate(45 12 12)"/></svg>`;
        return `<svg ${v}><line x1="12" y1="20" x2="12" y2="5"/><polyline points="6 11 12 5 18 11"/></svg>`;
    }

    function renderLaneAndExitHud(step) {
        const badge = $('nav-exit-badge');
        if (badge) {
            const hasExit = Number.isInteger(step?.exit) && step.exit > 0;
            const hasRef = typeof step?.exitRef === 'string' && step.exitRef.trim().length > 0;
            if (hasExit || hasRef) {
                badge.textContent = hasExit ? `Exit ${step.exit}` : `Exit ${step.exitRef}`;
                badge.classList.remove('hidden');
            } else {
                badge.textContent = '';
                badge.classList.add('hidden');
            }
        }
        const bar = $('nav-lanes-bar');
        if (!bar) return;
        bar.innerHTML = '';
        const lanes = Array.isArray(step?.lanes) && step.lanes.length ? step.lanes : null;
        if (!lanes) {
            bar.classList.add('hidden');
            return;
        }
        bar.classList.remove('hidden');
        lanes.forEach(lane => {
            const pill = document.createElement('div');
            pill.className = `lane-pill ${lane.valid ? 'valid' : 'dim'}`;
            pill.innerHTML = laneArrowSvg(lane.indications?.[0] || 'straight');
            bar.appendChild(pill);
        });
    }

    function maneuverIcon(step) {
        const v = 'viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"';
        if (!step) return `<svg ${v}><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>`;
        const type = String(step.type || 'turn').toLowerCase();
        const mod = String(step.modifier || '').toLowerCase();
        if (type === 'arrive' || type === 'destination') return `<svg ${v}><circle cx="12" cy="10" r="6"/><line x1="12" y1="16" x2="12" y2="22"/></svg>`;
        if (type === 'roundabout' || type === 'rotary' || type === 'exit roundabout' || type === 'exit_roundabout') return `<svg ${v}><circle cx="12" cy="12" r="7"/><polyline points="9 12 12 9 15 12"/></svg>`;
        if (mod.includes('uturn') || mod.includes('u-turn')) return `<svg ${v}><path d="M8 20V9a4 4 0 0 1 8 0v8"/><polyline points="13 14 16 17 19 14"/></svg>`;
        if (type === 'off ramp' || type === 'off_ramp') return `<svg ${v}><line x1="8" y1="20" x2="8" y2="6"/><path d="M8 14L17 5"/><polyline points="12 5 17 5 17 10"/></svg>`;
        if (type === 'merge') return `<svg ${v}><path d="M5 18 L12 10 L19 18"/><line x1="12" y1="10" x2="12" y2="4"/></svg>`;
        if (type === 'fork' || mod === 'slight left' || mod === 'slight right') {
            return mod.includes('left')
                ? `<svg ${v}><line x1="12" y1="20" x2="8" y2="6"/><polyline points="3 10 8 5 13 9"/></svg>`
                : `<svg ${v}><line x1="12" y1="20" x2="16" y2="6"/><polyline points="11 9 16 5 21 10"/></svg>`;
        }
        if (mod.includes('left') || type.includes('left')) return `<svg ${v}><line x1="12" y1="20" x2="12" y2="9"/><polyline points="5 16 12 9 19 16"/><polyline points="5 13 12 6 19 13" transform="rotate(-45 12 13)"/></svg>`;
        if (mod.includes('right') || type.includes('right')) return `<svg ${v}><line x1="12" y1="20" x2="12" y2="9"/><polyline points="5 16 12 9 19 16"/><polyline points="5 13 12 6 19 13" transform="rotate(45 12 13)"/></svg>`;
        return `<svg ${v}><line x1="12" y1="20" x2="12" y2="4"/><polyline points="6 10 12 4 18 10"/></svg>`;
    }

    function routeSample(payload) {
        if (!payload || !Number.isFinite(payload.estimated_lat) || !Number.isFinite(payload.estimated_lon)) return null;
        const gState = payload.gnss_state || 'STANDBY';
        const accuracy = Number.isFinite(payload.position_error) ? payload.position_error : (Number.isFinite(payload.gnss_accuracy) ? payload.gnss_accuracy : 40);
        const normalGnss = payload.status === 'active' && gState === 'NORMAL' && payload.gnss_available === true;
        const gnssTrusted = normalGnss && accuracy <= 30;
        const drReliable = payload.status === 'active' &&
            (gState === 'DEAD_RECKONING' || gState === 'GNSS_DEGRADED' || gState === 'REACQUIRING') &&
            payload.has_imu === true && !payload.low_confidence && accuracy <= 45;
        const canAdvance = normalGnss || drReliable;
        let heading = Number.isFinite(payload.heading) ? payload.heading : null;
        if (heading === null && payload.speed > 0.8 && state.activeRoute) {
            const idx = RouteProgress.index(state.activeRoute);
            const seg = state.nav && state.nav.appearance && Number.isInteger(state.nav.appearance.seg) ? state.nav.appearance.seg : 0;
            const a = idx.coords[seg];
            const b = idx.coords[seg + 1];
            if (a && b) heading = Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]);
        }
        return {
            lat: payload.estimated_lat,
            lon: payload.estimated_lon,
            heading,
            reliable: normalGnss,
            gnssTrusted,
            drReliable,
            canAdvance,
            teleported: Boolean(state.nav && (!state.nav.appearance || (gnssTrusted && state.nav.needsResync))),
            positionError: Math.min(250, Math.max(accuracy, normalGnss ? 15 : 45)),
            speed: payload.speed
        };
    }

    function arrivalEligible(sample, summary, index, along) {
        if (!sample || !sample.gnssTrusted || !index || !summary) return false;
        if (getRemainingStops().length > 0) return false;
        const dest = state.selectedDest;
        if (!dest) return false;
        const total = index.total || 0;
        const completed = total <= 35 ? (along >= total * 0.5) : (along >= total * 0.85 && summary.remaining <= 25);
        if (!completed) return false;
        return haversineMeters(sample.lat, sample.lon, dest.lat, dest.lon) <= 25;
    }

    function updateActiveNavigationProgress(payload) {
        const nav = state.nav;
        if (!nav || !state.activeRoute) return;
        const sample = routeSample(payload);
        if (!sample) return;
        const advanced = RouteProgress.advance(nav.index, nav.appearance, sample, {
            canAdvance: sample.canAdvance,
            drMode: !sample.gnssTrusted,
            teleported: sample.teleported
        });
        if (!advanced || !advanced.appearance) return;
        if (sample.canAdvance || !nav.appearance) {
            nav.appearance = advanced.appearance;
            if (sample.gnssTrusted) nav.needsResync = false;
        }

        const activeStop = currentPendingStop();
        if (activeStop && stopArrivalEligible(sample, activeStop)) {
            const reached = advancePastCurrentStop('completed');
            const nextTarget = currentPendingStop() || state.selectedDest;
            drawRoutePolylines();
            if (nextTarget) {
                speakText(`Arrived at ${reached.name}. Continuing to ${nextTarget.name}`);
                showToast(`Reached ${reached.name} · Next: ${nextTarget.name}`);
            }
            persistNavigation();
        }

        const summary = RouteProgress.summary(nav.index, nav.appearance, state.navMode);
        const along = nav.appearance ? nav.appearance.along : 0;
        const progress = nav.index.total > 0 ? along / nav.index.total : 0;
        if (!isHidden()) {
            renderActiveStep(summary.maneuverIdx, summary.distToManeuver, summary.remaining, summary.remainingDuration, payload.speed, progress);
            followCamera(cameraTarget());
        }
        syncBackgroundNotification(summary.maneuverIdx, summary.distToManeuver, summary.remaining, summary.remainingDuration, payload, false);

        if (arrivalEligible(sample, summary, nav.index, along)) {
            arrive();
            return;
        }
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const stepChanged = nav.lastPersistedStep !== summary.maneuverIdx;
        if (sample.canAdvance && (stepChanged || now - (nav.lastPersistAt || 0) >= 5000)) {
            nav.lastPersistAt = now;
            nav.lastPersistedStep = summary.maneuverIdx;
            persistNavigation();
        }
        maybeReroute(sample, advanced, summary, payload);
        maybeVoice(payload, sample, advanced, summary);
    }

    function speakText(text, forceSpeak = false) {
        if ((!state.voiceEnabled && !forceSpeak) || !text || typeof window === 'undefined') return;
        const bcp = window.XMapsI18n ? window.XMapsI18n.toBcp47(state.appLang) : 'en-IN';
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (tts) {
            tts.speak({ text, lang: bcp }).catch(() => {});
        } else if (window.speechSynthesis) {
            try {
                window.speechSynthesis.cancel();
                const utt = new SpeechSynthesisUtterance(text);
                utt.lang = bcp;
                utt.rate = 1.02;
                window.speechSynthesis.speak(utt);
            } catch (e) {
            }
        }
    }

    function silenceSpeech() {
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (tts) tts.stop().catch(() => {});
        if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
    }

    function loadVoicePrefs() {
        try {
            return JSON.parse(localStorage.getItem(VOICE_PREF_KEY) || '{}');
        } catch (e) {
            return {};
        }
    }

    function persistVoicePrefs() {
        localStorage.setItem(VOICE_PREF_KEY, JSON.stringify(voicePrefs));
    }

    function syncTtsVoiceSelect(voices) {
        const sel = $('setting-tts-voice');
        if (!sel) return;
        sel.innerHTML = '';
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = 'System Default';
        sel.appendChild(defOpt);
        (voices || []).forEach(v => {
            const opt = document.createElement('option');
            opt.value = v.id;
            opt.textContent = `${v.locale} (${v.networkRequired === false ? 'Offline' : 'Network'})`;
            sel.appendChild(opt);
        });
        if (voicePrefs.voiceId) sel.value = voicePrefs.voiceId;
    }

    async function selectVoice(preferCurrentLang = false) {
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (!tts) return;
        const installed = await tts.getVoices().catch(() => ({ voices: [] }));
        const voices = installed.voices || [];
        state.ttsVoices = voices;
        const langPrefix = state.appLang === 'hi' ? 'hi' : 'en';
        const matchingLang = voices.filter(v => String(v.locale || '').toLowerCase().startsWith(langPrefix));
        const pool = matchingLang.length ? matchingLang : voices;
        const current = !preferCurrentLang && voicePrefs.voiceId ? voices.find(v => v.id === voicePrefs.voiceId) : null;
        const preferred = current
            || pool.find(v => v.networkRequired === false)
            || pool[0]
            || voices.find(v => v.networkRequired === false);
        const voiceId = preferred ? preferred.id : '';
        if (voicePrefs.voiceId !== voiceId) {
            voicePrefs.voiceId = voiceId;
            persistVoicePrefs();
            if (voiceId) await tts.setVoice({ voiceId }).catch(() => {});
        }
        syncTtsVoiceSelect(voices);
    }

    function maybeVoice(payload, sample, advanced, summary) {
        if (!state.voiceEnabled) {
            voice.reset();
            return;
        }
        const now = Date.now();
        const route = state.activeRoute;
        const steps = route.steps || [];
        const step = steps[summary.maneuverIdx];
        const i18n = window.XMapsI18n;
        const isHi = state.appLang === 'hi';
        const off = advanced.offRoute && sample.reliable;
        const finalPhrase = summary.distToManeuver <= 12 && summary.maneuverIdx < steps.length
            ? (isHi && i18n ? i18n.formatNavigationSpeech({ step, units: state.units, lang: 'hi', mode: 'final' }) : step.instruction)
            : '';
        const upcomingPhrase = summary.distToManeuver > 12 && summary.distToManeuver <= voice.reminderDistance(summary.distToManeuver, payload.speed, state.navMode) && step
            ? (isHi && i18n
                ? i18n.formatNavigationSpeech({ step, distMeters: summary.distToManeuver, units: state.units, lang: 'hi', mode: 'upcoming' })
                : `In ${formatDistance(summary.distToManeuver)}, ${step.instruction || ''}`)
            : '';
        const phrase = voice.select({
            final: finalPhrase ? { key: `final:${summary.maneuverIdx}`, phrase: finalPhrase } : null,
            instruction: upcomingPhrase ? { key: `near:${summary.maneuverIdx}`, phrase: upcomingPhrase } : null,
            off: off && (!state.nav.offAnnounced || now - state.nav.offAnnounced > 20000)
                ? { key: `off:${Math.floor(now / 20000)}`, phrase: isHi ? 'आप मार्ग से हट गए हैं' : 'You have left the route' }
                : null
        }, now);
        if (off) state.nav.offAnnounced = now;
        if (phrase) {
            state.lastNavSpeechAt = Date.now();
            speakText(phrase);
        }
    }

    function deviationThreshold(sample) {
        return Math.min(75, Math.max(30, sample.positionError * 1.6));
    }

    function sameDest(a, b) {
        return Boolean(a && b && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6);
    }

    async function requestReroute(origin, options = {}) {
        const nav = state.nav;
        const dest = state.selectedDest;
        if (!nav || !dest || nav.arrived || state.uiMode !== 'nav') return;
        const session = nav;
        const version = nav.routeVersion;
        const reqId = (nav.rerouteSeq = (nav.rerouteSeq || 0) + 1);
        const mode = state.navMode === 'walking' ? 'walking' : 'driving';
        const remainingStops = getRemainingStops();
        const waypoints = [origin, ...remainingStops, dest];
        nav.rerouting = true;
        nav.rerouteTried = true;
        setRerouting(true);
        let result = null;
        try {
            const localMap = await ensureLocalMapForPoints(waypoints);
            const rerouteOpts = { mode, isOnline: state.online, forceOffline: !state.online, routePrefs: state.routePrefs };
            result = waypoints.length > 2
                ? await router.routeMultiStop(waypoints, localMap, rerouteOpts)
                : await router.route(origin.lat, origin.lon, dest.lat, dest.lon, localMap, rerouteOpts);
        } catch (e) {
            result = null;
        }
        if (!state.nav || state.nav !== session || session.arrived || state.uiMode !== 'nav' ||
            session.routeVersion !== version || session.rerouteSeq !== reqId || !sameDest(state.selectedDest, dest)) {
            return;
        }
        session.rerouting = false;
        setRerouting(false);
        session.lastRerouteAt = Date.now();
        const route = result && result.success ? result.routes?.[0] : null;
        if (!NavigatorsRouter.isValid(route, origin, dest)) {
            showToast(state.online
                ? 'Could not update the route. Keeping current route.'
                : (state.activeLocalMap ? 'Offline rerouting failed. Keeping current route.' : 'Offline rerouting unavailable: download this area.'), 4000);
            return;
        }
        state.activeRoute = route;
        state.routes = [route];
        state.selectedRouteIdx = 0;
        session.index = RouteProgress.index(route);
        session.appearance = null;
        session.offCount = 0;
        session.routeVersion = version + 1;
        if (overspeedMonitor) overspeedMonitor.reset();
        lastSpeedHudKey = '';
        drawRoutePolylines();
        updateStopNavUi();
        if (!options.silent) speakText('Rerouting complete. Continue on the new route');
        persistNavigation();
        prepareRouteCorridor();
    }

    function maybeReroute(sample, advanced, summary) {
        const nav = state.nav;
        if (!nav || nav.rerouting || nav.arrived || state.uiMode !== 'nav') return;
        const off = Boolean(sample?.gnssTrusted && advanced.offRoute && advanced.offDistance > deviationThreshold(sample));
        nav.offCount = off ? nav.offCount + 1 : 0;
        if (!sample?.gnssTrusted || nav.offCount < 4) return;
        if (Date.now() - nav.lastRerouteAt < 25000) return;
        if (summary.remaining < 30) return;
        requestReroute({ lat: sample.lat, lon: sample.lon });
    }

    function serializeNavigation() {
        const nav = state.nav;
        if (!nav || !state.activeRoute || nav.arrived) return null;
        const activeIdx = state.routes.indexOf(state.activeRoute);
        return {
            destination: state.selectedDest,
            origin: state.selectedOrigin,
            stops: mapStore.normalizeStopList(state.stops),
            activeStopIdx: state.activeStopIdx,
            optimizeStops: Boolean(state.optimizeStops),
            routePrefs: state.routePrefs,
            mode: state.navMode,
            routes: state.routes.map(({ _index, ...rest }) => rest),
            selectedRouteIdx: state.selectedRouteIdx,
            activeRoute: activeIdx >= 0 ? activeIdx : 0,
            appearance: nav.appearance,
            corridor: nav.corridor,
            tripSession: mapStore.getTripSettings().recordingEnabled ? state.tripSession : null
        };
    }

    function persistStopsDraftState() {
        mapStore.saveStopsDraft(state.stops, state.optimizeStops);
    }

    function addIntermediateStop(place) {
        if (state.stops.length >= 8) {
            showToast('Maximum 8 intermediate stops supported');
            return false;
        }
        const normalized = mapStore._normalizeStop(place, state.stops.length);
        if (!normalized) return false;
        state.stops.push(normalized);
        persistStopsDraftState();
        return normalized;
    }

    function removeIntermediateStop(idx) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= state.stops.length) return false;
        state.stops.splice(idx, 1);
        if (state.activeStopIdx >= state.stops.length) {
            state.activeStopIdx = Math.max(0, state.stops.length);
        }
        persistStopsDraftState();
        return true;
    }

    function moveIntermediateStop(fromIdx, toIdx) {
        if (!Number.isInteger(fromIdx) || !Number.isInteger(toIdx)) return false;
        if (fromIdx < 0 || toIdx < 0 || fromIdx >= state.stops.length || toIdx >= state.stops.length || fromIdx === toIdx) return false;
        const [item] = state.stops.splice(fromIdx, 1);
        state.stops.splice(toIdx, 0, item);
        persistStopsDraftState();
        return true;
    }

    function editIntermediateStop(idx, patch) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= state.stops.length || !patch || typeof patch !== 'object') return null;
        const merged = mapStore._normalizeStop({ ...state.stops[idx], ...patch, stopId: state.stops[idx].stopId }, idx);
        if (!merged) return null;
        state.stops[idx] = merged;
        persistStopsDraftState();
        return merged;
    }

    function getRemainingStops() {
        return state.stops.filter((s, i) => i >= state.activeStopIdx && s.status === 'pending');
    }

    function getRemainingWaypoints() {
        const list = [...getRemainingStops()];
        if (state.selectedDest) list.push(state.selectedDest);
        return list;
    }

    window.xmapsStops = {
        add: addIntermediateStop,
        remove: removeIntermediateStop,
        move: moveIntermediateStop,
        edit: editIntermediateStop,
        getAll: () => [...state.stops],
        getRemainingWaypoints
    };

    async function persistNavigation() {
        const payload = serializeNavigation();
        if (payload) await mapStore.saveNavigation('last_navigation', payload);
    }

    async function restoreNavigation(saved) {
        if (!saved || !saved.destination || !Array.isArray(saved.routes) || !saved.routes.length) return false;
        const validRoutes = saved.routes.filter(r => NavigatorsRouter.isValid(r, null, null));
        const requestedIdx = Number.isInteger(saved.selectedRouteIdx) ? saved.selectedRouteIdx : saved.activeRoute;
        const targetCandidate = Number.isInteger(requestedIdx) ? saved.routes[requestedIdx] : null;
        let activeIdx = validRoutes.indexOf(targetCandidate);
        if (activeIdx < 0) activeIdx = 0;
        if (!validRoutes.length || !validRoutes[activeIdx]) return false;

        state.selectedOrigin = saved.origin || null;
        state.selectedDest = saved.destination;
        state.stops = mapStore.normalizeStopList(saved.stops);
        state.activeStopIdx = Number.isInteger(saved.activeStopIdx) ? Math.max(0, Math.min(saved.activeStopIdx, state.stops.length)) : 0;
        currentPendingStop();
        state.optimizeStops = Boolean(saved.optimizeStops);
        if (saved.routePrefs) updateRoutePrefs(saved.routePrefs, false);
        state.navMode = saved.mode || 'driving';
        state.routes = validRoutes;
        state.selectedRouteIdx = activeIdx;
        state.activeRoute = validRoutes[activeIdx];
        await ensureLocalMapForPoints([state.selectedOrigin, ...state.stops, state.selectedDest].filter(Boolean));

        const restoredApp = RouteProgress.validAppearance(saved.appearance, state.activeRoute.coordinates.length)
            ? saved.appearance
            : null;
        state.nav = newNavigation(state.activeRoute, restoredApp);
        state.nav.stalePosition = true;
        state.nav.corridor = saved.corridor || null;
        if (saved.tripSession && mapStore.getTripSettings().recordingEnabled) {
            state.tripSession = saved.tripSession;
        } else {
            startTripSession();
        }
        voice.reset();
        if (destMarker && map) map.removeLayer(destMarker);
        if (map) destMarker = L.marker([saved.destination.lat, saved.destination.lon], { interactive: false, keyboard: false }).addTo(map);
        setUiMode('nav');
        lastStopNavUiKey = '';
        renderRouteStopsList();
        drawRoutePolylines();
        updateStopNavUi();
        const { index } = state.nav;
        const summary = RouteProgress.summary(index, state.nav.appearance, state.navMode);
        const along = state.nav.appearance ? state.nav.appearance.along : 0;
        const progress = index.total > 0 ? along / index.total : 0;
        renderActiveStep(summary.maneuverIdx, summary.distToManeuver, summary.remaining, summary.remainingDuration, 0, progress);
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (tts?.setMuted) await tts.setMuted({ muted: !state.voiceEnabled }).catch(() => {});
        if (engine) await engine.start(state.navMode === 'walking' ? 'walking' : 'vehicle', state.stepLength);
        if (plugin?.startBackgroundNavigation) {
            await plugin.startBackgroundNavigation({
                maneuver: state.activeRoute.steps?.[summary.maneuverIdx]?.instruction || 'Follow route',
                maneuverDistance: formatDistance(summary.distToManeuver),
                remainingDistance: formatDistance(summary.remaining),
                remainingTime: formatDuration(summary.remainingDuration),
                positioningMode: 'Position Uncertain',
                destination: state.selectedDest?.name || '',
                muted: !state.voiceEnabled
            }).catch(() => {});
        }
        return true;
    }

    async function prepareRouteCorridor() {
        const nav = state.nav;
        const route = state.activeRoute;
        if (!nav || !route || !route.coordinates) return;
        const radius = Math.min(2500, Math.max(400, Math.round((route.distance_m || 0) * 0.04)));
        const hash = route.routeId || NavigatorsRouter.hashRoute(route.coordinates, route.source || 'route', state.navMode);
        const key = `corridor:${state.navMode}:${hash}`;
        if (nav.corridor && nav.corridor.key === key) return;
        const lm = state.activeLocalMap;
        const roads = lm ? filterCorridorRoads(lm, route.coordinates, radius) : [];
        if (!roads.length) {
            nav.corridor = { key, radius, roadCount: 0 };
            return;
        }
        const bytes = new Blob([JSON.stringify(roads)]).size;
        showToast(`Saving offline route corridor (${formatBytes(bytes)})`);
        const saved = await mapStore.putCorridor(key, { roads, origin: lm.data.origin });
        if (!saved) {
            showToast('Route corridor not saved: local storage budget full', 4000);
            return;
        }
        nav.corridor = { key, radius, roadCount: roads.length };
        await persistNavigation();
    }

    function filterCorridorRoads(lm, coords, radius) {
        if (!lm || !lm.data || !Array.isArray(coords) || !coords.length) return [];
        const selected = [];
        for (const road of lm.data.roads || []) {
            if (!Array.isArray(road.points) || !road.points.length) continue;
            const hits = road.points.some(p => {
                const [lat, lon] = lm.toLatLon(p);
                return coords.some(c => haversineMeters(lat, lon, c[0], c[1]) <= radius);
            });
            if (hits) selected.push(road);
        }
        return selected;
    }

    function updateVoiceIcons() {
        $('icon-voice-on').classList.toggle('hidden', !state.voiceEnabled);
        $('icon-voice-off').classList.toggle('hidden', state.voiceEnabled);
    }

    async function searchPlaces(query) {
        const list = $('search-results-list');
        const trimmed = query.trim();

        if (!trimmed) {
            renderDefaultSearchLists();
            return;
        }

        const coordMatch = trimmed.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
        const results = [];
        if (coordMatch) {
            const lat = parseFloat(coordMatch[1]);
            const lon = parseFloat(coordMatch[2]);
            if (Math.abs(lat) <= 85 && Math.abs(lon) <= 180) {
                results.push({ name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, address: 'Direct coordinates', lat, lon, badge: 'Coords' });
            }
        }

        const lower = trimmed.toLowerCase();
        mapStore.getSavedPlaces().forEach(p => {
            if ((p.name || '').toLowerCase().includes(lower) || (p.address || '').toLowerCase().includes(lower)) {
                results.push({ name: p.name, address: p.address || 'Saved place', lat: p.lat, lon: p.lon, badge: 'Saved' });
            }
        });
        mapStore.getRecentDestinations().forEach(p => {
            if ((p.name || '').toLowerCase().includes(lower) || (p.address || '').toLowerCase().includes(lower)) {
                results.push({ name: p.name, address: p.address || 'Recent destination', lat: p.lat, lon: p.lon, badge: 'Recent' });
            }
        });
        const regions = await mapStore.listRegions({ validOnly: true });
        for (const reg of regions) {
            const lm = reg.data ? new LocalMap(reg.data) : null;
            if (!lm) continue;
            for (const poi of lm.data.pois || []) {
                if ((poi.name || '').toLowerCase().includes(lower) || (poi.category || '').toLowerCase().includes(lower)) {
                    results.push({ name: poi.name, address: `${poi.category} · ${reg.name}`, lat: poi.lat, lon: poi.lon, badge: 'Offline' });
                }
            }
            for (const road of lm.data.roads || []) {
                if ((road.name || '').toLowerCase().includes(lower) && road.points?.length) {
                    const mid = road.points[Math.floor(road.points.length / 2)];
                    const [lat, lon] = lm.toLatLon(mid);
                    results.push({ name: road.name, address: `Road · ${reg.name}`, lat, lon, badge: 'Offline' });
                }
                if (results.length >= 25) break;
            }
        }

        if (state.online && trimmed.length >= 2) {
            try {
                const url = `https://nominatim.openstreetmap.org/search?format=json&limit=8&q=${encodeURIComponent(trimmed)}`;
                const resp = await fetch(url, { headers: { 'Accept-Language': 'en' } });
                if (resp.ok) {
                    const data = await resp.json();
                    for (const item of data) {
                        results.push({
                            name: item.display_name.split(',')[0],
                            address: item.display_name,
                            lat: parseFloat(item.lat),
                            lon: parseFloat(item.lon),
                            badge: 'Online'
                        });
                    }
                }
            } catch (e) {
            }
        }

        list.innerHTML = '';
        if (!results.length) {
            list.innerHTML = `<div class="empty-state">${state.online ? 'No matching places found.' : 'Offline: no local matches in downloaded regions.'}</div>`;
            return [];
        }

        const seen = new Set();
        const unique = results.filter(r => {
            const k = `${r.name}:${r.lat.toFixed(4)}:${r.lon.toFixed(4)}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        }).slice(0, 20);
        unique.forEach(r => appendSearchResultRow(list, r));
        return unique;
    }

    function selectPlaceFromList(item) {
        mapStore.addRecentSearch(item);
        if (state.pickTarget !== 'origin' && !state.assignAnchorRole) mapStore.recordRecentDestination(item);
        $('search-modal').classList.add('hidden');
        $('saved-modal').classList.add('hidden');
        if (state.pickTarget === 'origin') {
            state.selectedOrigin = item;
            openRouteSelection(true);
        } else if (state.pickTarget === 'stop') {
            applyPickedStop(item);
        } else if (state.uiMode === 'route') {
            state.selectedDest = item;
            if (destMarker) map.removeLayer(destMarker);
            destMarker = L.marker([item.lat, item.lon], { interactive: false, keyboard: false }).addTo(map);
            openRouteSelection(true);
        } else {
            setDestination(item.lat, item.lon, item.name, item.address || 'Selected place');
        }
    }

    function appendSearchResultRow(container, item, options = {}) {
        const row = document.createElement('div');
        row.className = 'search-result-item';
        const isSaved = mapStore.isPlaceSaved(item.lat, item.lon);
        const allowDeleteRecent = Boolean(options.allowDeleteRecent);
        const saveSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
        const addSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
        const closeSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        row.innerHTML = `
            <button type="button" class="saved-row-main result-main">
                <div class="result-title"></div>
                <div class="result-sub"></div>
            </button>
            <div class="saved-row-actions">
                <span class="result-badge"></span>
                <button type="button" class="mini-icon-btn btn-inline-save${isSaved ? ' active' : ''}" aria-label="${isSaved ? 'Remove from saved places' : 'Save place'}">${isSaved ? saveSvg : addSvg}</button>
                ${allowDeleteRecent ? `<button type="button" class="mini-icon-btn btn-inline-del" aria-label="Remove from history">${closeSvg}</button>` : ''}
            </div>
        `;
        row.querySelector('.result-title').textContent = item.name;
        row.querySelector('.result-sub').textContent = item.address || `${item.lat.toFixed(4)}, ${item.lon.toFixed(4)}`;
        row.querySelector('.result-badge').textContent = item.badge || 'Place';
        row.querySelector('.saved-row-main').addEventListener('click', () => selectPlaceFromList(item));
        const saveBtn = row.querySelector('.btn-inline-save');
        saveBtn.addEventListener('click', () => {
            const nowSaved = mapStore.toggleSavedPlace(item);
            saveBtn.classList.toggle('active', nowSaved);
            saveBtn.textContent = nowSaved ? '✓' : '+';
            if (typeof saveBtn.setAttribute === 'function') saveBtn.setAttribute('aria-label', nowSaved ? 'Remove from saved places' : 'Save place');
            updateSavedPlaceButton();
            updateAnchorShortcuts();
            showToast(nowSaved ? 'Saved to places' : 'Removed from saved places');
        });
        if (allowDeleteRecent) {
            row.querySelector('.btn-inline-del').addEventListener('click', () => {
                const key = item.key || mapStore._coordKey(item.lat, item.lon);
                mapStore.deleteRecentDestination(key);
                mapStore.deleteRecentSearch(key);
                renderDefaultSearchLists();
                showToast('Removed from recent history');
            });
        }
        container.appendChild(row);
    }

    function mergeRecentPlaces() {
        const seen = new Set();
        const merged = [];
        for (const entry of [...mapStore.getRecentDestinations(), ...mapStore.getRecentSearches()]) {
            const key = entry.key || mapStore._coordKey(entry.lat, entry.lon);
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push({ ...entry, key, badge: 'Recent' });
            if (merged.length >= 20) break;
        }
        return merged;
    }

    function renderDefaultSearchLists() {
        const list = $('search-results-list');
        list.innerHTML = '';
        const saved = mapStore.getSavedPlaces();
        const recents = mergeRecentPlaces();
        if (!saved.length && !recents.length) {
            list.innerHTML = '<div class="empty-state">Search any address, road, coordinate, or downloaded place.</div>';
            return;
        }
        if (saved.length) {
            const h = document.createElement('div');
            h.className = 'section-label-row';
            h.innerHTML = '<span>Saved & Favourites</span>';
            list.appendChild(h);
            saved.slice(0, 6).forEach(p => {
                const badge = p.category === 'home' ? 'Home' : p.category === 'work' ? 'Work' : (p.isFavourite ? 'Fav' : 'Saved');
                appendSearchResultRow(list, { ...p, badge });
            });
        }
        if (recents.length) {
            const h = document.createElement('div');
            h.className = 'section-label-row';
            h.innerHTML = '<span>Recent Destinations</span><button type="button" class="btn-outline-sm btn-search-clear-recent">Clear</button>';
            h.querySelector('.btn-search-clear-recent').addEventListener('click', () => {
                mapStore.clearRecentDestinations();
                mapStore.clearRecentSearches();
                renderDefaultSearchLists();
                showToast('Recent history cleared');
            });
            list.appendChild(h);
            recents.slice(0, 8).forEach(r => appendSearchResultRow(list, r, { allowDeleteRecent: true }));
        }
    }

    async function searchNearbyCategory(cat) {
        if (categoryGroup) {
            map.removeLayer(categoryGroup);
            categoryGroup = null;
        }
        if (state.activeCategory === cat) {
            state.activeCategory = null;
            document.querySelectorAll('.chip-btn').forEach(b => b.classList.remove('active'));
            return;
        }
        state.activeCategory = cat;
        document.querySelectorAll('.chip-btn').forEach(b => b.classList.toggle('active', b.dataset.cat === cat));

        const center = map.getCenter();
        const markers = [];

        if (state.activeLocalMap) {
            for (const poi of state.activeLocalMap.data.pois || []) {
                if (poi.category === cat) markers.push(poi);
            }
        }

        if (state.online && !markers.length) {
            try {
                const tagMap = {
                    fuel: 'fuel',
                    parking: 'parking',
                    restaurant: 'restaurant|cafe|fast_food',
                    hospital: 'hospital|clinic|pharmacy',
                    atm: 'atm|bank'
                };
                const d = 0.025;
                const bbox = `${center.lat - d},${center.lng - d},${center.lat + d},${center.lng + d}`;
                const q = `[out:json][timeout:12];node["amenity"~"${tagMap[cat] || cat}"](${bbox});out 25;`;
                const resp = await fetch('https://overpass-api.de/api/interpreter', {
                    method: 'POST',
                    body: new URLSearchParams({ data: q })
                });
                if (resp.ok) {
                    const json = await resp.json();
                    for (const el of json.elements || []) {
                        markers.push({
                            name: el.tags?.name || cat.toUpperCase(),
                            category: cat,
                            lat: el.lat,
                            lon: el.lon
                        });
                    }
                }
            } catch (e) {
            }
        }

        if (!markers.length) {
            showToast(`No nearby ${cat} places found`);
            return;
        }

        const pins = markers.map(poi => {
            const icon = L.divIcon({
                className: 'poi-map-pin',
                html: `<div class="poi-pin-inner poi-${cat}"></div>`,
                iconSize: [14, 14],
                iconAnchor: [7, 7]
            });
            const m = L.marker([poi.lat, poi.lon], { icon });
            m.on('click', () => setDestination(poi.lat, poi.lon, poi.name, poi.category));
            return m;
        });
        categoryGroup = L.featureGroup(pins).addTo(map);
        showToast(`${pins.length} ${cat} locations shown`);
    }

    function requestOfflineConfirm({ text, confirmLabel = 'Delete', onConfirm }) {
        state.pendingOfflineConfirm = { onConfirm };
        const bar = $('offline-confirm-bar');
        const msg = $('offline-confirm-text');
        const yesBtn = $('btn-offline-confirm-yes');
        if (msg) msg.textContent = text;
        if (yesBtn) yesBtn.textContent = confirmLabel;
        if (bar) bar.classList.remove('hidden');
    }

    function clearOfflineConfirm() {
        state.pendingOfflineConfirm = null;
        if ($('offline-confirm-bar')) $('offline-confirm-bar').classList.add('hidden');
    }

    function openOfflineRename(reg) {
        state.offlineRenameId = reg.id;
        const bar = $('offline-rename-bar');
        const input = $('offline-rename-input');
        if (input) input.value = reg.name || '';
        if (bar) {
            bar.classList.remove('hidden');
            if (input && typeof input.focus === 'function') input.focus();
        }
    }

    async function refreshOfflineModal() {
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        if (plugin) {
            try {
                const stats = await plugin.getStorageStats();
                $('offline-device-free').textContent = `${formatBytes(stats.freeBytes)} free`;
            } catch {
                $('offline-device-free').textContent = 'Unavailable';
            }
        } else {
            $('offline-device-free').textContent = 'Web Storage';
        }

        const usage = await mapStore.getCacheUsage();
        if ($('offline-quota-select')) {
            $('offline-quota-select').value = String(usage.totalQuotaBytes);
        }
        if ($('offline-total-usage')) {
            $('offline-total-usage').textContent = `${formatBytes(usage.totalBytes)} / ${formatBytes(usage.totalQuotaBytes)}`;
        }
        if ($('offline-total-bar')) {
            const totalPct = usage.totalQuotaBytes > 0
                ? Math.min(100, Math.round((usage.totalBytes / usage.totalQuotaBytes) * 100))
                : 0;
            $('offline-total-bar').style.width = `${totalPct}%`;
        }
        if ($('offline-storage-breakdown')) {
            $('offline-storage-breakdown').textContent = `Regions: ${formatBytes(usage.regionBytes)} · Corridors: ${formatBytes(usage.corridorBytes)} · Tiles: ${formatBytes(usage.tileBytes)}`;
        }
        $('offline-tile-usage').textContent = `${formatBytes(usage.tileBytes)} / ${formatBytes(mapStore.tileLimitBytes)} (${usage.tileCount} tiles)`;
        const pct = Math.min(100, Math.round((usage.tileBytes / mapStore.tileLimitBytes) * 100));
        $('offline-tile-bar').style.width = `${pct}%`;

        if ($('offline-selected-center')) {
            $('offline-selected-center').textContent = state.offlinePickCenter
                ? `Selected: ${state.offlinePickCenter.lat.toFixed(4)}, ${state.offlinePickCenter.lon.toFixed(4)}`
                : 'Center: Current map view';
        }
        if ($('btn-toggle-coverage')) {
            $('btn-toggle-coverage').textContent = state.showCoverageOverlay ? 'Coverage: On' : 'Coverage: Off';
            $('btn-toggle-coverage').setAttribute('aria-pressed', String(state.showCoverageOverlay));
        }

        $('offline-est-size').textContent = `~${formatBytes(mapStore.estimateRegionSizeBytes(state.selectedRadius))}`;
        $('offline-net-warning').classList.toggle('hidden', state.online);

        const regions = await mapStore.listRegions();
        syncProtectedRegions(regions);
        drawOfflineCoverageOverlay(regions);

        const updPrefs = mapStore.getOfflineUpdatePrefs();
        if ($('setting-offline-auto-update')) $('setting-offline-auto-update').checked = updPrefs.autoUpdateEnabled;
        if ($('setting-offline-wifi-only')) $('setting-offline-wifi-only').checked = updPrefs.wifiOnly;
        if ($('setting-offline-update-days')) $('setting-offline-update-days').value = String(updPrefs.maxAgeDays);
        if ($('offline-outdated-banner')) {
            const outdated = mapStore.detectOutdatedRegions(regions, updPrefs.maxAgeDays);
            if (outdated.length) {
                $('offline-outdated-banner').textContent = `${outdated.length} region(s) older than ${updPrefs.maxAgeDays} days ready for update.`;
                $('offline-outdated-banner').classList.remove('hidden');
            } else {
                $('offline-outdated-banner').classList.add('hidden');
            }
        }

        const container = $('offline-regions-list');
        container.innerHTML = '';
        if (!regions.length) {
            container.innerHTML = '<div class="empty-state">No offline regions downloaded yet.</div>';
            return;
        }
        regions.forEach(reg => {
            const card = document.createElement('div');
            card.className = 'region-card';
            const status = reg.status || 'ready';
            const isReady = status === 'ready';
            const isProtected = isReady && mapStore.isRegionProtected(reg.id);
            const dateStr = reg.downloadedAt ? new Date(reg.downloadedAt).toLocaleDateString() : '';
            const statusClass = isProtected ? 'protected' : status;
            const statusLabel = isProtected
                ? 'In Use'
                : status === 'ready'
                    ? 'Ready'
                    : status === 'downloading'
                        ? 'Downloading'
                        : status === 'cancelled'
                            ? 'Cancelled'
                            : status === 'corrupted'
                                ? 'Corrupted'
                                : 'Failed';
            const errHtml = !isReady && reg.error ? `<div class="region-meta">${reg.error}</div>` : '';
            let actionsHtml = '';
            if (isReady) {
                actionsHtml = `
                    <button class="btn-primary-sm" data-act="load" type="button">Use on Map</button>
                    <button class="btn-outline-sm" data-act="rename" type="button">Rename</button>
                    <button class="btn-outline-sm" data-act="update" type="button">Update</button>
                    <button class="btn-outline-sm" data-act="delete" type="button"${isProtected ? ' disabled' : ''}>Delete</button>
                `;
            } else if (status === 'downloading') {
                actionsHtml = `<button class="btn-danger-text" data-act="cancel" type="button">Cancel</button>`;
            } else {
                actionsHtml = `
                    <button class="btn-primary-sm" data-act="retry" type="button">Retry</button>
                    <button class="btn-outline-sm" data-act="rename" type="button">Rename</button>
                    <button class="btn-outline-sm" data-act="delete" type="button">Delete</button>
                `;
            }

            card.innerHTML = `
                <div class="region-head">
                    <span class="region-name"></span>
                    <span class="status-pill status-${statusClass}">${statusLabel}</span>
                    <span class="result-badge">${formatBytes(reg.sizeBytes || 0)}</span>
                </div>
                <div class="region-meta">${reg.roadCount || 0} roads · ${reg.poiCount || 0} POIs · ${(reg.radiusMeters / 1000).toFixed(1)} km · ${dateStr}</div>
                ${errHtml}
                <div class="region-actions">${actionsHtml}</div>
            `;
            card.querySelector('.region-name').textContent = reg.name;

            if (isReady) {
                card.querySelector('[data-act="load"]').addEventListener('click', () => {
                    activateLocalRegion(reg, true);
                    $('offline-modal').classList.add('hidden');
                    showToast(`Loaded ${reg.name}`);
                });
                card.querySelector('[data-act="update"]').addEventListener('click', () => {
                    if (!state.online) {
                        showToast('Connect to the internet to update');
                        return;
                    }
                    startRegionDownload(reg.origin.lat, reg.origin.lon, reg.name, reg.radiusMeters, reg.id);
                });
            } else if (status === 'downloading') {
                card.querySelector('[data-act="cancel"]').addEventListener('click', () => {
                    mapStore.cancelDownload(reg.id);
                    if (state.dlAbortController) state.dlAbortController.abort();
                });
            } else {
                card.querySelector('[data-act="retry"]').addEventListener('click', () => {
                    if (!state.online) {
                        showToast('Connect to the internet to retry');
                        return;
                    }
                    startRegionDownload(reg.origin.lat, reg.origin.lon, reg.name, reg.radiusMeters, reg.id);
                });
            }

            if (status !== 'downloading') {
                card.querySelector('[data-act="rename"]').addEventListener('click', () => openOfflineRename(reg));
                card.querySelector('[data-act="delete"]').addEventListener('click', () => {
                    if (mapStore.isRegionProtected(reg.id)) {
                        showToast('Cannot delete region active in navigation');
                        return;
                    }
                    requestOfflineConfirm({
                        text: `Delete offline region "${reg.name}" (${formatBytes(reg.sizeBytes || 0)})?`,
                        confirmLabel: 'Delete',
                        onConfirm: async () => {
                            try {
                                await mapStore.deleteRegion(reg.id);
                                if (state.activeRegionId === reg.id) {
                                    state.activeRegionId = null;
                                    state.activeLocalMap = null;
                                    drawOfflineVectorOverlay();
                                }
                                await refreshOfflineModal();
                                showToast('Offline region deleted');
                            } catch (err) {
                                showToast(err.message || 'Cannot delete region');
                            }
                        }
                    });
                });
            }
            container.appendChild(card);
        });
    }

    async function runSafeAutoOfflineUpdates(forceCheck = false) {
        if (state.uiMode === 'nav') {
            return { skipped: true, reason: 'active_navigation', updatedIds: [], failedIds: [] };
        }
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        let capabilities = { online: state.online, unmetered: state.online, battery: { pct: 100, charging: true } };
        if (plugin && typeof plugin.getCapabilities === 'function') {
            try {
                const cap = await plugin.getCapabilities();
                if (cap && typeof cap === 'object') {
                    capabilities = {
                        online: cap.online !== undefined ? Boolean(cap.online) : state.online,
                        unmetered: cap.unmetered !== undefined ? Boolean(cap.unmetered) : true,
                        battery: cap.battery || capabilities.battery
                    };
                }
            } catch {}
        }
        const res = await mapStore.runAutoOfflineUpdates({
            capabilities,
            isNavigating: state.uiMode === 'nav',
            forceCheck
        });
        if (res.updatedIds?.length) {
            const regions = await mapStore.listRegions({ validOnly: true });
            drawOfflineCoverageOverlay(regions);
            if (state.activeRegionId && res.updatedIds.includes(state.activeRegionId)) {
                const refreshed = regions.find(r => r.id === state.activeRegionId);
                if (refreshed?.data) activateLocalRegion(refreshed, false);
            }
        }
        return res;
    }

    window.xmapsOfflineUpdates = {
        getPrefs: () => mapStore.getOfflineUpdatePrefs(),
        setPrefs: (p) => mapStore.setOfflineUpdatePrefs(p),
        runCheck: runSafeAutoOfflineUpdates
    };

    function syncAndroidAutoState(step = null, nextStep = null, stepDist = 0, remDist = 0, remDur = 0) {
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        if (!plugin || typeof plugin.syncCarState !== 'function') return;
        const chosen = state.routes[state.selectedRouteIdx] || state.routes[0];
        const saved = mapStore.getSavedPlaces().slice(0, 6).map(p => ({
            name: p.name,
            address: p.address || '',
            lat: p.lat,
            lon: p.lon
        }));
        const stepText = step
            ? (state.appLang === 'hi' && window.XMapsI18n ? window.XMapsI18n.translateManeuver(step, 'hi') : step.instruction)
            : '';
        const nextText = nextStep
            ? (state.appLang === 'hi' && window.XMapsI18n ? window.XMapsI18n.translateManeuver(nextStep, 'hi') : nextStep.instruction)
            : '';
        plugin.syncCarState({
            uiMode: state.uiMode,
            destinationName: state.selectedDest?.name || '',
            destinationLat: state.selectedDest?.lat,
            destinationLon: state.selectedDest?.lon,
            instruction: stepText,
            nextInstruction: nextText,
            maneuverType: step?.type || 'turn',
            maneuverModifier: step?.modifier || '',
            roundaboutExit: Number.isInteger(step?.exit) ? step.exit : 0,
            stepDistanceMeters: Number.isFinite(stepDist) ? stepDist : 0,
            remainingMeters: state.uiMode === 'nav' ? remDist : (chosen?.distance_m || 0),
            remainingSeconds: Math.round(state.uiMode === 'nav' ? remDur : (chosen?.duration_s || 0)),
            muted: !state.voiceEnabled,
            savedPlaces: saved
        }).catch(() => {});
    }

    function handleAndroidAutoCommand(ev) {
        if (!ev || !ev.action) return;
        if (ev.action === 'select_destination' && Number.isFinite(ev.lat) && Number.isFinite(ev.lon)) {
            setDestination(ev.lat, ev.lon, ev.label || 'Selected Destination', '');
            if (getCurrentOrigin()) openRouteSelection(true);
        } else if (ev.action === 'start_navigation') {
            if (state.routes.length && state.selectedDest) startTurnByTurnNavigation();
        } else if (ev.action === 'stop_navigation') {
            if (state.uiMode === 'nav') exitTurnByTurnNavigation();
        } else if (ev.action === 'toggle_mute') {
            state.voiceEnabled = !state.voiceEnabled;
            if ($('setting-voice')) $('setting-voice').checked = state.voiceEnabled;
            saveSettings();
            updateVoiceIcons();
            if (!state.voiceEnabled) silenceSpeech();
            syncAndroidAutoState();
        } else if (ev.action === 'voice_command') {
            openVoiceModal(true);
        }
    }

    window.xmapsCarAuto = {
        sync: () => syncAndroidAutoState(),
        dispatchCommand: handleAndroidAutoCommand
    };

    function formatSpeedDisplay(mps) {
        if (!Number.isFinite(mps) || mps < 0) return '--';
        if (state.units === 'imperial') return `${(mps * 2.23694).toFixed(1)} mph`;
        return `${(mps * 3.6).toFixed(1)} km/h`;
    }

    function clearRecordedTripLayer() {
        if (tripRouteGroup && map) {
            map.removeLayer(tripRouteGroup);
            tripRouteGroup = null;
        }
        if ($('btn-clear-trip-overlay')) $('btn-clear-trip-overlay').classList.add('hidden');
    }

    function setActiveBottomTab(tabName) {
        state.activeTab = tabName;
        document.querySelectorAll('.bottom-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
    }

    function viewRecordedTripOnMap(trip) {
        clearRecordedTripLayer();
        const pts = Array.isArray(trip?.trackPoints) ? trip.trackPoints : [];
        if (pts.length < 2 || !map) {
            showToast('No recorded track points for this trip');
            return;
        }
        const layers = [];
        const boundsPts = [];
        let segCoords = [];
        let segGnss = pts[0][3] === 1;
        const flushSegment = () => {
            if (segCoords.length < 2) return;
            layers.push(L.polyline(segCoords, segGnss
                ? { color: '#1A73E8', weight: 6, opacity: 0.92 }
                : { color: '#F59E0B', weight: 5, opacity: 0.92, dashArray: '6 6' }
            ));
        };
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            if (!Array.isArray(p) || p.length < 2) continue;
            const ll = [p[0], p[1]];
            boundsPts.push(ll);
            const isGnss = p[3] === 1;
            if (!segCoords.length) {
                segCoords = [ll];
                segGnss = isGnss;
            } else if (isGnss === segGnss) {
                segCoords.push(ll);
            } else {
                segCoords.push(ll);
                flushSegment();
                segCoords = [ll];
                segGnss = isGnss;
            }
        }
        flushSegment();
        if (!layers.length) {
            showToast('No recorded track points for this trip');
            return;
        }
        tripRouteGroup = L.featureGroup(layers).addTo(map);
        if (boundsPts.length >= 2) {
            map.fitBounds(L.latLngBounds(boundsPts), { padding: [70, 120] });
        }
        if ($('btn-clear-trip-overlay')) $('btn-clear-trip-overlay').classList.remove('hidden');
        if ($('trips-modal')) $('trips-modal').classList.add('hidden');
        setActiveBottomTab('explore');
        const fromName = trip.origin?.name || 'Origin';
        const toName = trip.destination?.name || 'Destination';
        showToast(`Recorded track: ${fromName} → ${toName}`);
    }

    function requestTripsConfirm({ text, confirmLabel = 'Delete', onConfirm }) {
        state.pendingTripsConfirm = { onConfirm };
        if ($('trips-confirm-text')) $('trips-confirm-text').textContent = text;
        if ($('btn-trips-confirm-yes')) $('btn-trips-confirm-yes').textContent = confirmLabel;
        if ($('trips-confirm-bar')) $('trips-confirm-bar').classList.remove('hidden');
    }

    function clearTripsConfirm() {
        state.pendingTripsConfirm = null;
        if ($('trips-confirm-bar')) $('trips-confirm-bar').classList.add('hidden');
    }

    function renderTripAnalytics(trips) {
        const grid = $('trips-stats-grid');
        if (!grid || !window.XMapsTripHistory) return;
        const stats = window.XMapsTripHistory.computeAnalytics(trips, state.tripPeriod);
        grid.innerHTML = '';
        const sym = window.XMapsVehicleEnergy ? window.XMapsVehicleEnergy.currencySymbol(state.vehicleProfile?.currency) : '₹';
        const items = [
            { label: 'Trips', val: `${stats.tripCount} (${stats.completedCount} done)` },
            { label: 'Travelled', val: stats.tripCount ? formatDistance(stats.totalDistanceMeters) : '0 m' },
            { label: 'GNSS / Dead Reckoning', val: `${stats.gnssDistanceMeters > 0 ? formatDistance(stats.gnssDistanceMeters) : '0 m'} · ${stats.drDistanceMeters > 0 ? formatDistance(stats.drDistanceMeters) : '0 m'}` },
            { label: 'Duration / Outage', val: `${stats.totalDurationSec > 0 ? formatDuration(stats.totalDurationSec) : '0 min'} · ${stats.outageDurationSec > 0 ? `${Math.round(stats.outageDurationSec)}s` : '0s'}` },
            { label: 'Avg Speed', val: formatSpeedDisplay(stats.avgSpeedMps) },
            { label: 'Max Reliable', val: formatSpeedDisplay(stats.maxReliableSpeedMps) },
            { label: 'Est. Cost / Actual', val: `Est: ${sym}${stats.estimatedCostTotal || 0} · Actual: ${sym}${stats.actualExpenseTotal || 0}` }
        ];
        items.forEach(item => {
            const tile = document.createElement('div');
            tile.className = 'trip-stat-tile';
            tile.innerHTML = `<span class="trip-stat-label"></span><span class="trip-stat-val"></span>`;
            tile.querySelector('.trip-stat-label').textContent = item.label;
            tile.querySelector('.trip-stat-val').textContent = item.val;
            grid.appendChild(tile);
        });
    }

    function renderTripsList(trips) {
        const container = $('trips-list');
        if (!container || !window.XMapsTripHistory) return;
        const filtered = window.XMapsTripHistory.filterTrips(trips, {
            query: state.tripQuery,
            dateFilter: state.tripDateFilter
        });
        container.innerHTML = '';
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.textContent = trips.length ? 'No trips match current search or date filter.' : 'No recorded trips yet.';
            container.appendChild(empty);
            return;
        }
        filtered.forEach(trip => {
            const card = document.createElement('div');
            card.className = 'region-card';
            const fromName = trip.origin?.name || 'Origin';
            const toName = trip.destination?.name || 'Destination';
            const isExpanded = state.expandedTripId === trip.id;
            const dateLabel = new Date(trip.startedAt || trip.endedAt).toLocaleString();
            const stopsList = Array.isArray(trip.stops) ? trip.stops.map(s => s.name).filter(Boolean) : [];
            const modeLabel = trip.mode === 'walking' ? 'Walking' : 'Driving';
            const statusLabel = trip.status === 'completed' ? 'Completed' : 'Ended';
            const hasTrack = Array.isArray(trip.trackPoints) && trip.trackPoints.length >= 2;

            const sym = window.XMapsVehicleEnergy ? window.XMapsVehicleEnergy.currencySymbol(trip.currency) : '₹';
            const estText = trip.estimatedCost !== null ? `${sym}${trip.estimatedCost}` : '--';
            const actText = trip.actualExpense !== null ? `${sym}${trip.actualExpense}` : 'Not logged';

            card.innerHTML = `
                <div class="region-head">
                    <span class="region-name"></span>
                    <span class="status-pill ${trip.status === 'completed' ? 'status-ready' : 'status-downloading'}">${statusLabel}</span>
                    <span class="result-badge">${modeLabel}</span>
                </div>
                <div class="region-meta">${dateLabel} · ${formatDistance(trip.actualDistanceMeters)} · ${trip.durationSec > 0 ? formatDuration(trip.durationSec) : '0 min'}</div>
                <div class="trip-detail-box ${isExpanded ? '' : 'hidden'}">
                    <div class="trip-det-stops"></div>
                    <div class="trip-det-gnss">GNSS: ${trip.gnssDistanceMeters > 0 ? formatDistance(trip.gnssDistanceMeters) : '0 m'} · DR: ${trip.drDistanceMeters > 0 ? formatDistance(trip.drDistanceMeters) : '0 m'} · Outage: ${Math.round(trip.outageDurationSec || 0)}s</div>
                    <div class="trip-det-speed">Avg: ${formatSpeedDisplay(trip.avgSpeedMps)} · Max reliable: ${formatSpeedDisplay(trip.maxReliableSpeedMps)}</div>
                    <div class="trip-det-cost">Est. Cost: ${estText} · Actual Recorded: ${actText}</div>
                    <div class="trip-expense-row">
                        <input class="num-input trip-expense-input" type="number" min="0" step="1" placeholder="Actual" aria-label="Actual trip expense" value="${trip.actualExpense !== null ? trip.actualExpense : ''}">
                        <button class="btn-outline-sm" data-act="save-expense" type="button">Log Expense</button>
                    </div>
                </div>
                <div class="region-actions">
                    <button class="btn-outline-sm" data-act="details" type="button">${isExpanded ? 'Hide Summary' : 'Summary'}</button>
                    <button class="btn-primary-sm" data-act="map" type="button"${hasTrack ? '' : ' disabled'}>Route</button>
                    <button class="btn-outline-sm" data-act="gpx" type="button"${Array.isArray(trip.trackPoints) && trip.trackPoints.length ? '' : ' disabled'}>GPX</button>
                    <button class="btn-outline-sm" data-act="delete" type="button">Delete</button>
                </div>
            `;
            card.querySelector('.region-name').textContent = `${fromName} → ${toName}`;
            card.querySelector('.trip-det-stops').textContent = stopsList.length
                ? `Stops (${stopsList.length}): ${stopsList.join(' → ')}`
                : 'Stops: Direct route';

            card.querySelector('[data-act="details"]').addEventListener('click', () => {
                state.expandedTripId = isExpanded ? null : trip.id;
                renderTripsList(state.cachedTrips);
            });
            card.querySelector('[data-act="map"]').addEventListener('click', () => viewRecordedTripOnMap(trip));
            if (card.querySelector('[data-act="save-expense"]')) {
                card.querySelector('[data-act="save-expense"]').addEventListener('click', async () => {
                    const inp = card.querySelector('.trip-expense-input');
                    await mapStore.setTripActualExpense(trip.id, inp ? inp.value : null);
                    await refreshTripsModal();
                    showToast('Actual trip expense saved');
                });
            }
            card.querySelector('[data-act="gpx"]').addEventListener('click', () => {
                if (!window.XMapsTripHistory) return;
                const gpx = window.XMapsTripHistory.tripToGpx(trip);
                if (!gpx || !(trip.trackPoints || []).length) {
                    showToast('No track points to export');
                    return;
                }
                const slug = (trip.id || 'trip').replace(/[^a-zA-Z0-9_-]/g, '_');
                downloadTextFile(`xmaps-${slug}.gpx`, 'application/gpx+xml', gpx);
                showToast('GPX track exported locally');
            });
            card.querySelector('[data-act="delete"]').addEventListener('click', () => {
                requestTripsConfirm({
                    text: `Delete trip "${fromName} → ${toName}"?`,
                    confirmLabel: 'Delete',
                    onConfirm: async () => {
                        await mapStore.deleteTrip(trip.id);
                        if (state.expandedTripId === trip.id) state.expandedTripId = null;
                        await refreshTripsModal();
                        showToast('Trip deleted');
                    }
                });
            });
            container.appendChild(card);
        });
    }

    function downloadTextFile(filename, mimeType, content) {
        window.__lastExportedFile = { filename, mimeType, content };
        try {
            if (typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function' || typeof document?.createElement !== 'function') {
                return;
            }
            const blob = new Blob([content], { type: mimeType });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            if (document.body && typeof document.body.appendChild === 'function') document.body.appendChild(a);
            if (typeof a.click === 'function') a.click();
            setTimeout(() => {
                if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
                if (a && typeof a.remove === 'function') a.remove();
            }, 250);
        } catch {}
    }

    async function refreshTripsModal() {
        const settings = mapStore.getTripSettings();
        if ($('setting-trip-recording')) $('setting-trip-recording').checked = settings.recordingEnabled;
        if ($('setting-trip-retention')) $('setting-trip-retention').value = String(settings.retentionDays);
        const trips = await mapStore.listTrips();
        state.cachedTrips = trips;
        renderTripAnalytics(trips);
        renderTripsList(trips);
    }

    window.xmapsTrips = {
        refresh: refreshTripsModal,
        list: () => mapStore.listTrips(),
        getAnalytics: (period) => window.XMapsTripHistory
            ? window.XMapsTripHistory.computeAnalytics(state.cachedTrips, period || state.tripPeriod)
            : null,
        exportCsv: () => window.XMapsTripHistory ? window.XMapsTripHistory.tripsToCsv(state.cachedTrips) : '',
        exportGpx: (trip) => window.XMapsTripHistory ? window.XMapsTripHistory.tripToGpx(trip) : '',
        clearOverlay: clearRecordedTripLayer
    };

    function recenterMapFromAction() {
        if (state.uiMode === 'nav') {
            state.navFollowCamera = true;
            if ($('btn-nav-recenter')) $('btn-nav-recenter').classList.add('hidden');
            if (typeof followCamera === 'function' && typeof cameraTarget === 'function') {
                followCamera(cameraTarget());
            } else if (state.lastFix && map) {
                map.setView([state.lastFix.lat, state.lastFix.lon], Math.max(map.getZoom(), 17));
            }
            return true;
        }
        if (state.lastFix && map) {
            map.setView([state.lastFix.lat, state.lastFix.lon], Math.max(map.getZoom(), 16));
            return true;
        }
        showToast('Waiting for GNSS location');
        return false;
    }

    function setVoiceUiState(listening, statusLabel, transcriptText) {
        const badge = $('voice-status-badge');
        const btn = $('btn-voice-listen');
        if (badge) {
            badge.textContent = statusLabel || (listening ? 'Listening...' : 'Tap Mic to Speak');
            badge.className = `status-pill ${listening ? 'status-downloading' : 'status-ready'}`;
        }
        if (btn) {
            btn.textContent = listening ? 'Stop Listening' : 'Tap to Speak (Single Shot)';
            btn.classList.toggle('btn-voice-active', Boolean(listening));
        }
        if ($('btn-nav-mic')) $('btn-nav-mic').classList.toggle('btn-voice-active', Boolean(listening));
        if ($('btn-voice-search')) $('btn-voice-search').classList.toggle('btn-voice-active', Boolean(listening));
        if (transcriptText !== undefined && $('voice-transcript-box')) {
            $('voice-transcript-box').textContent = transcriptText;
        }
    }

    function clearVoiceEndConfirm() {
        state.pendingVoiceEndConfirm = false;
        if ($('voice-confirm-bar')) $('voice-confirm-bar').classList.add('hidden');
    }

    function ensureSpeechController() {
        if (speechController || !window.XMapsVoiceCommands?.createSpeechController) return speechController;
        const nativeSpeech = window.Capacitor?.Plugins?.XMapsSpeech || null;
        const webCtor = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;
        speechController = window.XMapsVoiceCommands.createSpeechController({
            nativePlugin: nativeSpeech,
            webRecognitionCtor: webCtor,
            onState: ({ listening }) => {
                setVoiceUiState(listening, listening ? 'Listening (Single Shot)...' : 'Tap Mic to Speak');
            },
            onPartial: (text) => {
                setVoiceUiState(true, 'Listening...', text);
            },
            onResult: (text) => {
                setVoiceUiState(false, 'Recognized', text || 'Nothing captured');
                if (text) executeVoiceText(text);
                else showToast('No speech matched');
            },
            onError: (msg) => {
                setVoiceUiState(false, 'Unavailable', msg);
                showToast(msg);
            }
        });
        return speechController;
    }

    async function refreshVoiceDisclosure() {
        const ctrl = ensureSpeechController();
        if (!ctrl || !$('voice-disclosure-box')) return null;
        const info = await ctrl.getCapabilities();
        $('voice-disclosure-box').textContent = info.disclosure;
        return info;
    }

    async function openVoiceModal(autoListen = false) {
        if ($('voice-lang-select')) $('voice-lang-select').value = state.voiceLang;
        if ($('voice-modal')) $('voice-modal').classList.remove('hidden');
        await refreshVoiceDisclosure();
        if (autoListen) {
            const ctrl = ensureSpeechController();
            if (ctrl) await ctrl.start(state.voiceLang);
        }
    }

    async function closeVoiceModal() {
        if (speechController) await speechController.stop();
        clearVoiceEndConfirm();
        if ($('voice-modal')) $('voice-modal').classList.add('hidden');
    }

    async function confirmAndEndNavigationFromVoice() {
        clearVoiceEndConfirm();
        if (speechController) await speechController.stop();
        if ($('voice-modal')) $('voice-modal').classList.add('hidden');
        if (state.uiMode !== 'nav') {
            showToast('No active navigation to end');
            return false;
        }
        await exitTurnByTurnNavigation();
        showToast('Navigation ended');
        return true;
    }

    async function executeVoiceText(rawText) {
        const vc = window.XMapsVoiceCommands;
        if (!vc) return { action: 'unsupported' };
        const cmd = vc.parseVoiceCommand(rawText, {
            lang: state.voiceLang,
            hasPendingEndConfirm: state.pendingVoiceEndConfirm
        });

        if (cmd.action === 'empty') {
            showToast('Enter or speak a destination or command');
            return cmd;
        }
        if (cmd.action === 'clarify') {
            const msg = cmd.reason === 'missing_stop_query'
                ? 'Specify stop name, e.g. "Add stop Central Mall"'
                : 'Specify a destination name to search';
            setVoiceUiState(false, 'Needs Details', msg);
            showToast(msg);
            return cmd;
        }
        if (cmd.action === 'confirm_end') {
            await confirmAndEndNavigationFromVoice();
            return cmd;
        }
        if (cmd.action === 'cancel_end') {
            clearVoiceEndConfirm();
            setVoiceUiState(false, 'Cancelled', 'Continuing navigation');
            showToast('Navigation continues');
            return cmd;
        }
        if (cmd.action === 'end_nav') {
            if (state.uiMode !== 'nav') {
                setVoiceUiState(false, 'Idle', 'No active navigation to end');
                showToast('No active navigation to end');
                return cmd;
            }
            state.pendingVoiceEndConfirm = true;
            if ($('voice-confirm-text')) $('voice-confirm-text').textContent = 'End active navigation? Say yes or tap End Navigation.';
            if ($('voice-confirm-bar')) $('voice-confirm-bar').classList.remove('hidden');
            if ($('voice-modal')) $('voice-modal').classList.remove('hidden');
            if (state.voiceEnabled) speakText('Confirm ending navigation?');
            return cmd;
        }
        if (cmd.action === 'mute') {
            state.voiceEnabled = false;
            if ($('setting-voice')) $('setting-voice').checked = false;
            saveSettings();
            updateVoiceIcons();
            silenceSpeech();
            await closeVoiceModal();
            showToast('Voice guidance muted');
            return cmd;
        }
        if (cmd.action === 'unmute') {
            state.voiceEnabled = true;
            if ($('setting-voice')) $('setting-voice').checked = true;
            saveSettings();
            updateVoiceIcons();
            await closeVoiceModal();
            speakText('Voice guidance enabled');
            showToast('Voice guidance enabled');
            return cmd;
        }
        if (cmd.action === 'recenter') {
            await closeVoiceModal();
            recenterMapFromAction();
            showToast('Map recentered');
            return cmd;
        }
        if (cmd.action === 'home' || cmd.action === 'work') {
            await closeVoiceModal();
            await navigateToAnchor(cmd.action);
            return cmd;
        }
        if (cmd.action === 'select_route') {
            if (!state.routes.length || cmd.routeIndex >= state.routes.length) {
                showToast(`Route ${cmd.routeIndex + 1} unavailable`);
                return cmd;
            }
            selectRouteOption(cmd.routeIndex);
            await closeVoiceModal();
            showToast(`Selected route ${cmd.routeIndex + 1}`);
            return cmd;
        }
        if (cmd.action === 'start_nav') {
            if (!state.routes.length || !state.selectedDest) {
                showToast('Select a destination and route first');
                return cmd;
            }
            await closeVoiceModal();
            await startTurnByTurnNavigation();
            return cmd;
        }
        if (cmd.action === 'add_stop') {
            await closeVoiceModal();
            state.pickTarget = 'stop';
            state.editingStopIdx = null;
            if ($('search-input')) $('search-input').value = cmd.query;
            if ($('btn-clear-search')) $('btn-clear-search').classList.remove('hidden');
            const matches = await searchPlaces(cmd.query);
            if (matches.length) {
                selectPlaceFromList(matches[0]);
            } else {
                updateAnchorShortcuts();
                if ($('search-modal')) $('search-modal').classList.remove('hidden');
                showToast(`No exact stop match for "${cmd.query}"`);
            }
            return cmd;
        }
        if (cmd.action === 'search') {
            await closeVoiceModal();
            state.pickTarget = 'destination';
            state.assignAnchorRole = null;
            if ($('search-input')) $('search-input').value = cmd.query;
            if ($('btn-clear-search')) $('btn-clear-search').classList.remove('hidden');
            const matches = await searchPlaces(cmd.query);
            if (cmd.autoNavigate && matches.length) {
                selectPlaceFromList(matches[0]);
            } else {
                updateAnchorShortcuts();
                if ($('search-modal')) $('search-modal').classList.remove('hidden');
            }
            return cmd;
        }
        return cmd;
    }

    window.xmapsVoice = {
        parse: (t, opts) => window.XMapsVoiceCommands ? window.XMapsVoiceCommands.parseVoiceCommand(t, { lang: state.voiceLang, hasPendingEndConfirm: state.pendingVoiceEndConfirm, ...(opts || {}) }) : null,
        runText: executeVoiceText,
        setLanguage: (lang) => {
            if (!window.XMapsVoiceCommands) return state.voiceLang;
            state.voiceLang = window.XMapsVoiceCommands.normalizeLanguage(lang);
            if ($('voice-lang-select')) $('voice-lang-select').value = state.voiceLang;
            saveSettings();
            return state.voiceLang;
        },
        openModal: openVoiceModal,
        startListening: () => ensureSpeechController()?.start(state.voiceLang),
        stopListening: () => ensureSpeechController()?.stop(),
        getStatus: () => ({
            language: state.voiceLang,
            listening: Boolean(speechController && speechController.isListening()),
            pendingEndConfirm: state.pendingVoiceEndConfirm
        })
    };

    async function startRegionDownload(lat, lon, name, radiusMeters, id = null) {
        if (!state.online) {
            showToast('Offline: internet required to download region');
            return;
        }
        if (state.dlAbortController) return;
        state.dlAbortController = new AbortController();
        const progWrap = $('offline-download-progress');
        const bar = $('offline-dl-bar');
        const status = $('offline-dl-status');
        progWrap.classList.remove('hidden');
        bar.classList.add('indeterminate');
        bar.style.width = '40%';
        $('btn-download-region').disabled = true;

        try {
            const record = await mapStore.downloadRegion({
                id,
                name: name || `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
                lat,
                lon,
                radiusMeters,
                overwrite: Boolean(id),
                signal: state.dlAbortController.signal,
                onProgress: (pct, msg, meta) => {
                    if (meta?.regionId) state.activeDownloadRegionId = meta.regionId;
                    if (meta?.indeterminate || !Number.isFinite(pct)) {
                        bar.classList.add('indeterminate');
                        bar.style.width = '40%';
                    } else {
                        bar.classList.remove('indeterminate');
                        bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
                    }
                    status.textContent = msg;
                }
            });
            activateLocalRegion(record, false);
            state.offlinePickCenter = null;
            showToast(`Saved ${record.name}`);
        } catch (err) {
            if (err.name === 'AbortError') showToast('Download cancelled');
            else showToast(err.message || 'Download failed');
        } finally {
            state.dlAbortController = null;
            state.activeDownloadRegionId = null;
            bar.classList.remove('indeterminate');
            progWrap.classList.add('hidden');
            $('btn-download-region').disabled = false;
            await refreshOfflineModal();
        }
    }

    function openSavedRename(place) {
        state.renameTargetId = place.id || place.key;
        const bar = $('saved-rename-bar');
        const input = $('saved-rename-input');
        if (input) input.value = place.name || '';
        if (bar) bar.classList.remove('hidden');
        if (input) setTimeout(() => input.focus(), 30);
    }

    function renderSavedModal(filterOverride) {
        if (typeof filterOverride === 'string') state.savedFilter = filterOverride;
        const filter = state.savedFilter || 'all';
        document.querySelectorAll('.saved-tab-btn').forEach(btn => {
            const active = btn.dataset.savedFilter === filter;
            btn.classList.toggle('active', active);
            if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });

        const anchorsRow = $('saved-anchors-row');
        if (anchorsRow) {
            anchorsRow.innerHTML = '';
            for (const role of ['home', 'work']) {
                const label = role === 'home' ? 'Home' : 'Work';
                const anchor = mapStore.getAnchorPlace(role);
                const card = document.createElement('div');
                card.className = 'saved-anchor-card';
                card.innerHTML = `
                    <div class="saved-anchor-title"></div>
                    <div class="saved-anchor-sub"></div>
                    <div class="anchor-actions">
                        <button type="button" class="btn-primary-sm btn-anchor-go">${anchor ? 'Go' : 'Set'}</button>
                        ${anchor ? '<button type="button" class="btn-outline-sm btn-anchor-edit">Edit</button><button type="button" class="btn-outline-sm btn-anchor-remove">Remove</button>' : ''}
                    </div>
                `;
                card.querySelector('.saved-anchor-title').textContent = label;
                card.querySelector('.saved-anchor-sub').textContent = anchor ? anchor.name : 'Not set';
                card.querySelector('.btn-anchor-go').addEventListener('click', () => navigateToAnchor(role));
                if (anchor) {
                    card.querySelector('.btn-anchor-edit').addEventListener('click', () => {
                        state.assignAnchorRole = role;
                        state.pickTarget = 'destination';
                        $('saved-modal').classList.add('hidden');
                        updateAnchorShortcuts();
                        $('search-modal').classList.remove('hidden');
                        renderDefaultSearchLists();
                        showToast(`Choose new ${label} location`);
                    });
                    card.querySelector('.btn-anchor-remove').addEventListener('click', () => {
                        mapStore.removeAnchorPlace(role);
                        updateAnchorShortcuts();
                        updateSavedPlaceButton();
                        renderSavedModal();
                        showToast(`${label} removed`);
                    });
                }
                anchorsRow.appendChild(card);
            }
        }

        const list = $('saved-places-list');
        list.innerHTML = '';
        const clearRecentBtn = $('btn-clear-recent');

        if (filter === 'recent') {
            if ($('saved-tools-bar')) $('saved-tools-bar').classList.add('hidden');
            if ($('saved-collections-panel')) $('saved-collections-panel').classList.add('hidden');
            const recents = mergeRecentPlaces();
            if (clearRecentBtn) clearRecentBtn.classList.toggle('hidden', recents.length === 0);
            if (!recents.length) {
                list.innerHTML = '<div class="empty-state">No recent destinations yet.</div>';
                return;
            }
            recents.forEach(item => appendSearchResultRow(list, item, { allowDeleteRecent: true }));
            return;
        }

        if ($('saved-tools-bar')) $('saved-tools-bar').classList.remove('hidden');
        if ($('saved-collections-panel')) {
            $('saved-collections-panel').classList.toggle('hidden', filter !== 'collections');
            if (filter === 'collections') renderCollectionsList();
        }
        if (clearRecentBtn) clearRecentBtn.classList.add('hidden');
        const colFilter = filter === 'collections' ? state.activeCollectionId : null;
        const places = mapStore.querySavedPlaces({
            filter: filter === 'collections' ? 'all' : filter,
            collectionId: colFilter,
            query: state.savedSearchQuery,
            sortBy: state.savedSortBy
        });
        if (!places.length) {
            list.innerHTML = filter === 'favourites'
                ? '<div class="empty-state">Tap Favourite on any place to star it here.</div>'
                : '<div class="empty-state">Tap Save on any destination to bookmark it for offline access.</div>';
            return;
        }

        const starSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
        const editSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
        const delSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        places.forEach(p => {
            const row = document.createElement('div');
            row.className = 'saved-row-item';
            const isFav = Boolean(p.isFavourite || p.category === 'favourite');
            const badge = p.category === 'home' ? 'Home' : p.category === 'work' ? 'Work' : (isFav ? 'Fav' : 'Saved');
            row.innerHTML = `
                <button type="button" class="saved-row-main">
                    <div class="result-title"></div>
                    <div class="result-sub"></div>
                </button>
                <div class="saved-row-actions">
                    <span class="result-badge"></span>
                    <button type="button" class="mini-icon-btn btn-row-fav${isFav ? ' active' : ''}" aria-label="${isFav ? 'Remove favourite' : 'Add favourite'}">${starSvg}</button>
                    <button type="button" class="mini-icon-btn btn-row-rename" aria-label="Rename place">${editSvg}</button>
                    <button type="button" class="mini-icon-btn btn-row-delete" aria-label="Delete saved place">${delSvg}</button>
                </div>
            `;
            row.querySelector('.result-title').textContent = p.name;
            row.querySelector('.result-sub').textContent = p.address || `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;
            row.querySelector('.result-badge').textContent = badge;
            row.querySelector('.saved-row-main').addEventListener('click', () => selectPlaceFromList(p));
            row.querySelector('.btn-row-fav').addEventListener('click', () => {
                const nowFav = mapStore.toggleFavouritePlace(p);
                updateSavedPlaceButton();
                renderSavedModal();
                showToast(nowFav ? 'Added to favourites' : 'Removed from favourites');
            });
            row.querySelector('.btn-row-rename').addEventListener('click', () => openSavedRename(p));
            row.querySelector('.btn-row-delete').addEventListener('click', () => {
                mapStore.deleteSavedPlace(p.id || p.key);
                updateSavedPlaceButton();
                updateAnchorShortcuts();
                renderSavedModal();
                showToast('Place deleted');
            });
            list.appendChild(row);
        });
    }

    function collectionIconSvg(iconName) {
        const v = 'viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
        if (iconName === 'star') return `<svg ${v}><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
        if (iconName === 'work') return `<svg ${v}><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>`;
        if (iconName === 'medical') return `<svg ${v}><path d="M12 5v14M5 12h14"/></svg>`;
        if (iconName === 'travel') return `<svg ${v}><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>`;
        return `<svg ${v}><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
    }

    function renderCollectionsList() {
        const list = $('saved-collections-list');
        if (!list) return;
        const cols = mapStore.getCollections();
        list.innerHTML = '';
        if (!cols.length) {
            list.innerHTML = '<div class="empty-state">Create a custom list to organize places offline.</div>';
            return;
        }
        cols.forEach(col => {
            const count = mapStore.querySavedPlaces({ collectionId: col.id }).length;
            const active = state.activeCollectionId === col.id;
            const card = document.createElement('div');
            card.className = 'region-card';
            card.innerHTML = `
                <div class="region-head">
                    <span class="region-icon">${collectionIconSvg(col.icon)}</span>
                    <span class="region-name"></span>
                    <span class="result-badge">${count} places</span>
                </div>
                <div class="region-actions">
                    <button class="btn-outline-sm" data-act="select" type="button">${active ? 'All Lists' : 'Filter'}</button>
                    <button class="btn-outline-sm" data-act="export" type="button">Export</button>
                    <button class="btn-outline-sm" data-act="rename" type="button">Rename</button>
                    <button class="btn-outline-sm" data-act="delete" type="button">Delete</button>
                </div>
            `;
            card.querySelector('.region-name').textContent = col.name;
            card.querySelector('[data-act="select"]').addEventListener('click', () => {
                state.activeCollectionId = active ? null : col.id;
                renderSavedModal('collections');
            });
            card.querySelector('[data-act="export"]').addEventListener('click', () => {
                exportSavedPlacesFormat('geojson', col);
            });
            card.querySelector('[data-act="rename"]').addEventListener('click', () => {
                const next = $('collection-name-input') ? $('collection-name-input').value.trim() : '';
                if (!next) {
                    showToast('Enter new name in box then tap Rename');
                    return;
                }
                mapStore.renameCollection(col.id, next);
                if ($('collection-name-input')) $('collection-name-input').value = '';
                renderSavedModal('collections');
                showToast(`Renamed list to ${next}`);
            });
            card.querySelector('[data-act="delete"]').addEventListener('click', () => {
                mapStore.deleteCollection(col.id);
                if (state.activeCollectionId === col.id) state.activeCollectionId = null;
                renderSavedModal('collections');
                showToast('Collection deleted (places kept)');
            });
            list.appendChild(card);
        });
    }

    function previewPlacesImportText(text, filenameHint = '') {
        const io = window.XMapsCollectionsIo;
        if (!io) return null;
        const preview = io.previewPlacesImport(text, filenameHint, mapStore.getSavedPlaces());
        state.pendingImportPreview = preview;
        if ($('saved-import-summary')) {
            $('saved-import-summary').textContent = `${preview.format.toUpperCase()}: ${preview.validPlaces.length} new, ${preview.duplicates.length} duplicate(s) skipped, ${preview.invalidCount} invalid.`;
        }
        const sel = $('saved-import-collection');
        if (sel) {
            sel.innerHTML = '';
            const noneOpt = document.createElement('option');
            noneOpt.value = '';
            noneOpt.textContent = 'No collection (Saved Places)';
            sel.appendChild(noneOpt);
            mapStore.getCollections().forEach(c => {
                const opt = document.createElement('option');
                opt.value = c.id;
                opt.textContent = c.name;
                sel.appendChild(opt);
            });
            if (state.activeCollectionId) sel.value = state.activeCollectionId;
        }
        if ($('saved-import-preview')) $('saved-import-preview').classList.remove('hidden');
        return preview;
    }

    function commitPendingImport(overrideCollectionId = null) {
        if (!state.pendingImportPreview) return { importedCount: 0, skippedDuplicates: 0 };
        const selVal = $('saved-import-collection') ? $('saved-import-collection').value : '';
        const colId = overrideCollectionId || selVal || null;
        const res = mapStore.importValidatedPlaces(state.pendingImportPreview.validPlaces, {
            skipDuplicates: true,
            collectionId: colId
        });
        state.pendingImportPreview = null;
        if ($('saved-import-preview')) $('saved-import-preview').classList.add('hidden');
        renderSavedModal();
        showToast(`Imported ${res.importedCount} places (${res.skippedDuplicates} duplicates skipped)`);
        return res;
    }

    function exportSavedPlacesFormat(format = 'geojson', collectionObj = null) {
        const io = window.XMapsCollectionsIo;
        if (!io) return '';
        const col = collectionObj || (state.activeCollectionId ? mapStore.getCollections().find(c => c.id === state.activeCollectionId) : null);
        const places = mapStore.querySavedPlaces({
            filter: state.savedFilter === 'favourites' ? 'favourites' : 'all',
            collectionId: col ? col.id : null,
            query: state.savedSearchQuery,
            sortBy: state.savedSortBy
        });
        if (!places.length) {
            showToast('No places to export');
            return '';
        }
        const title = col ? col.name : 'X MAPS Saved Places';
        const slug = col ? col.name.toLowerCase().replace(/[^a-z0-9]+/g, '_') : 'saved_places';
        if (format === 'gpx') {
            const out = io.placesToGpx(places, title);
            downloadTextFile(`xmaps-${slug}.gpx`, 'application/gpx+xml', out);
            showToast(`Exported ${places.length} places to GPX`);
            return out;
        }
        if (format === 'csv') {
            const out = io.placesToCsv(places);
            downloadTextFile(`xmaps-${slug}.csv`, 'text/csv;charset=utf-8', out);
            showToast(`Exported ${places.length} places to CSV`);
            return out;
        }
        const out = io.placesToGeoJson(places, title);
        downloadTextFile(`xmaps-${slug}.geojson`, 'application/geo+json', out);
        showToast(`Exported ${places.length} places to GeoJSON`);
        return out;
    }

    window.xmapsSavedIo = {
        previewImport: previewPlacesImportText,
        commitImport: commitPendingImport,
        exportPlaces: exportSavedPlacesFormat,
        collections: () => mapStore.getCollections(),
        collectionIconSvg
    };

    function bindEvents() {
        $('btn-open-search').addEventListener('click', () => {
            state.assignAnchorRole = null;
            state.pickTarget = 'destination';
            $('btn-use-my-location').classList.add('hidden');
            updateAnchorShortcuts();
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
            setTimeout(() => $('search-input').focus(), 50);
        });

        $('btn-shortcut-home').addEventListener('click', () => navigateToAnchor('home'));
        $('btn-shortcut-work').addEventListener('click', () => navigateToAnchor('work'));

        $('btn-close-search').addEventListener('click', () => {
            state.assignAnchorRole = null;
            $('search-modal').classList.add('hidden');
        });
        $('btn-clear-search').addEventListener('click', () => {
            $('search-input').value = '';
            $('btn-clear-search').classList.add('hidden');
            renderDefaultSearchLists();
        });

        let searchTimer = null;
        $('search-input').addEventListener('input', (e) => {
            const val = e.target.value;
            $('btn-clear-search').classList.toggle('hidden', !val);
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => searchPlaces(val), 280);
        });

        $('btn-choose-on-map').addEventListener('click', () => {
            state.selectingOnMap = true;
            $('search-modal').classList.add('hidden');
            showToast('Tap any point on the map');
        });

        $('btn-use-my-location').addEventListener('click', () => {
            state.assignAnchorRole = null;
            $('search-modal').classList.add('hidden');
            if (state.pickTarget === 'origin') {
                state.selectedOrigin = null;
                openRouteSelection(true);
            }
        });

        document.querySelectorAll('.chip-btn').forEach(btn => {
            btn.addEventListener('click', () => searchNearbyCategory(btn.dataset.cat));
        });

        $('btn-layers').addEventListener('click', () => $('layers-sheet').classList.toggle('hidden'));
        document.querySelectorAll('.layer-option').forEach(btn => {
            btn.addEventListener('click', () => {
                applyMapLayer(btn.dataset.layer);
                $('layers-sheet').classList.add('hidden');
            });
        });

        $('btn-recenter').addEventListener('click', () => {
            if (!recenterMapFromAction()) {
                checkPermissionsAndCapabilities();
            }
        });

        if ($('btn-voice-search')) {
            $('btn-voice-search').addEventListener('click', () => openVoiceModal(false));
        }
        if ($('btn-search-modal-voice')) {
            $('btn-search-modal-voice').addEventListener('click', () => openVoiceModal(false));
        }
        if ($('btn-nav-mic')) {
            $('btn-nav-mic').addEventListener('click', () => openVoiceModal(false));
        }
        if ($('btn-close-voice')) {
            $('btn-close-voice').addEventListener('click', () => closeVoiceModal());
        }
        if ($('voice-lang-select')) {
            $('voice-lang-select').addEventListener('change', (e) => {
                window.xmapsVoice.setLanguage(e.target.value);
                refreshVoiceDisclosure();
            });
        }
        if ($('btn-voice-listen')) {
            $('btn-voice-listen').addEventListener('click', async () => {
                const ctrl = ensureSpeechController();
                if (!ctrl) return;
                if (ctrl.isListening()) await ctrl.stop();
                else await ctrl.start(state.voiceLang);
            });
        }
        if ($('btn-voice-run-text')) {
            $('btn-voice-run-text').addEventListener('click', async () => {
                const val = $('voice-fallback-input') ? $('voice-fallback-input').value : '';
                if (!val.trim()) {
                    showToast('Enter a command or destination');
                    return;
                }
                if ($('voice-fallback-input')) $('voice-fallback-input').value = '';
                await executeVoiceText(val);
            });
        }
        if ($('voice-fallback-input')) {
            $('voice-fallback-input').addEventListener('keydown', async (e) => {
                if (e.key === 'Enter') {
                    const val = $('voice-fallback-input').value;
                    if (!val.trim()) return;
                    $('voice-fallback-input').value = '';
                    await executeVoiceText(val);
                }
            });
        }
        document.querySelectorAll('.voice-hint-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                const cmd = btn.dataset.cmd || '';
                if (cmd) executeVoiceText(cmd);
            });
        });
        if ($('btn-voice-confirm-no')) {
            $('btn-voice-confirm-no').addEventListener('click', () => {
                clearVoiceEndConfirm();
                setVoiceUiState(false, 'Cancelled', 'Navigation continues');
            });
        }
        if ($('btn-voice-confirm-yes')) {
            $('btn-voice-confirm-yes').addEventListener('click', () => confirmAndEndNavigationFromVoice());
        }

        $('btn-directions-fab').addEventListener('click', () => {
            if (state.selectedDest) openRouteSelection(true);
            else {
                state.pickTarget = 'destination';
                $('search-modal').classList.remove('hidden');
                renderDefaultSearchLists();
                setTimeout(() => $('search-input').focus(), 50);
            }
        });

        $('btn-close-dest').addEventListener('click', () => setUiMode('explore'));
        $('btn-dest-directions').addEventListener('click', () => openRouteSelection(true));
        $('btn-dest-add-stop').addEventListener('click', () => {
            if (!state.selectedDest) return;
            const added = addIntermediateStop(state.selectedDest);
            if (added) {
                showToast(`Added stop: ${added.name}`);
                openRouteSelection(false);
            }
        });
        $('btn-dest-save').addEventListener('click', () => {
            if (!state.selectedDest) return;
            const saved = mapStore.toggleSavedPlace(state.selectedDest);
            updateSavedPlaceButton();
            updateAnchorShortcuts();
            showToast(saved ? 'Saved to places' : 'Removed from saved places');
        });
        $('btn-dest-fav').addEventListener('click', () => {
            if (!state.selectedDest) return;
            const fav = mapStore.toggleFavouritePlace(state.selectedDest);
            updateSavedPlaceButton();
            showToast(fav ? 'Added to favourites' : 'Removed from favourites');
        });
        $('btn-dest-home').addEventListener('click', () => assignCurrentDestinationAs('home'));
        $('btn-dest-work').addEventListener('click', () => assignCurrentDestinationAs('work'));
        $('btn-dest-download').addEventListener('click', () => {
            if (state.selectedDest) {
                map.setView([state.selectedDest.lat, state.selectedDest.lon], 15);
                $('offline-region-name').value = state.selectedDest.name;
            }
            $('offline-modal').classList.remove('hidden');
            refreshOfflineModal();
        });

        $('btn-route-back').addEventListener('click', () => setUiMode('explore'));
        $('btn-pick-origin').addEventListener('click', () => {
            state.pickTarget = 'origin';
            $('btn-use-my-location').classList.remove('hidden');
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
        });
        $('btn-pick-dest').addEventListener('click', () => {
            state.pickTarget = 'destination';
            state.editingStopIdx = null;
            $('btn-use-my-location').classList.add('hidden');
            updateAnchorShortcuts();
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
        });
        $('btn-add-stop').addEventListener('click', () => {
            state.pickTarget = 'stop';
            state.editingStopIdx = null;
            $('btn-use-my-location').classList.add('hidden');
            updateAnchorShortcuts();
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
        });
        $('btn-optimize-stops').addEventListener('click', () => {
            state.optimizeStops = !state.optimizeStops;
            persistStopsDraftState();
            renderRouteStopsList();
            if (state.selectedDest && getCurrentOrigin()) computeRoutes();
        });
        $('btn-swap-points').addEventListener('click', () => {
            const oldOrigin = getCurrentOrigin();
            const oldDest = state.selectedDest;
            state.selectedOrigin = oldDest;
            state.selectedDest = oldOrigin;
            openRouteSelection(true);
        });

        document.querySelectorAll('.mode-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                state.navMode = btn.dataset.mode;
                document.querySelectorAll('.mode-tab').forEach(b => b.classList.toggle('active', b === btn));
                syncRoutePrefControls();
                computeRoutes();
            });
        });

        $('btn-start-navigation').addEventListener('click', startTurnByTurnNavigation);
        $('btn-exit-navigation').addEventListener('click', exitTurnByTurnNavigation);
        $('btn-nav-skip-stop').addEventListener('click', () => skipCurrentStop());
        $('btn-nav-recenter').addEventListener('click', () => {
            state.navFollowCamera = true;
            $('btn-nav-recenter').classList.add('hidden');
            if (state.lastFix) map.setView([state.lastFix.lat, state.lastFix.lon], 17);
        });
        $('btn-nav-overview').addEventListener('click', () => {
            state.navFollowCamera = false;
            $('btn-nav-recenter').classList.remove('hidden');
            if (state.activeRoute) fitRouteBounds(state.activeRoute.coordinates);
        });
        $('btn-nav-voice').addEventListener('click', async () => {
            state.voiceEnabled = !state.voiceEnabled;
            $('setting-voice').checked = state.voiceEnabled;
            saveSettings();
            updateVoiceIcons();
            const tts = window.Capacitor?.Plugins?.XMapsTts;
            if (tts?.setMuted) await tts.setMuted({ muted: !state.voiceEnabled }).catch(() => {});
            if (!state.voiceEnabled) silenceSpeech();
            else if (tts) {
                await selectVoice();
                speakText('Voice guidance on');
            }
            if (state.uiMode === 'nav' && state.nav) {
                const s = RouteProgress.summary(state.nav.index, state.nav.appearance, state.navMode);
                syncBackgroundNotification(s.maneuverIdx, s.distToManeuver, s.remaining, s.remainingDuration, state.lastEstimate, true);
            }
        });

        document.querySelectorAll('.bottom-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const t = tab.dataset.tab;
                document.querySelectorAll('.bottom-tab').forEach(b => b.classList.toggle('active', b === tab));
                state.activeTab = t;
                if (t === 'saved') {
                    renderSavedModal();
                    $('saved-modal').classList.remove('hidden');
                    $('offline-modal').classList.add('hidden');
                    if ($('trips-modal')) $('trips-modal').classList.add('hidden');
                    if ($('settings-modal')) $('settings-modal').classList.add('hidden');
                } else if (t === 'offline') {
                    $('offline-modal').classList.remove('hidden');
                    $('saved-modal').classList.add('hidden');
                    if ($('trips-modal')) $('trips-modal').classList.add('hidden');
                    if ($('settings-modal')) $('settings-modal').classList.add('hidden');
                    refreshOfflineModal();
                } else if (t === 'trips') {
                    $('saved-modal').classList.add('hidden');
                    $('offline-modal').classList.add('hidden');
                    if ($('settings-modal')) $('settings-modal').classList.add('hidden');
                    if ($('trips-modal')) $('trips-modal').classList.remove('hidden');
                    refreshTripsModal();
                } else if (t === 'settings') {
                    $('saved-modal').classList.add('hidden');
                    $('offline-modal').classList.add('hidden');
                    if ($('trips-modal')) $('trips-modal').classList.add('hidden');
                    syncDiagnostics(state.lastEstimate);
                    if ($('settings-modal')) $('settings-modal').classList.remove('hidden');
                } else {
                    $('saved-modal').classList.add('hidden');
                    $('offline-modal').classList.add('hidden');
                    if ($('trips-modal')) $('trips-modal').classList.add('hidden');
                    if ($('settings-modal')) $('settings-modal').classList.add('hidden');
                }
            });
        });

        $('btn-offline-shortcut').addEventListener('click', () => {
            $('offline-modal').classList.remove('hidden');
            refreshOfflineModal();
        });
        $('btn-close-offline').addEventListener('click', () => {
            $('offline-modal').classList.add('hidden');
            setActiveBottomTab('explore');
        });
        $('btn-close-saved').addEventListener('click', () => {
            state.renameTargetId = null;
            if ($('saved-rename-bar')) $('saved-rename-bar').classList.add('hidden');
            $('saved-modal').classList.add('hidden');
            setActiveBottomTab('explore');
        });
        if ($('btn-close-trips')) {
            $('btn-close-trips').addEventListener('click', () => {
                $('trips-modal').classList.add('hidden');
                clearTripsConfirm();
                setActiveBottomTab('explore');
            });
        }
        document.querySelectorAll('.trip-period-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                state.tripPeriod = btn.dataset.period || 'daily';
                document.querySelectorAll('.trip-period-btn').forEach(b => b.classList.toggle('active', b === btn));
                renderTripAnalytics(state.cachedTrips);
            });
        });
        if ($('trip-search-input')) {
            $('trip-search-input').addEventListener('input', (e) => {
                state.tripQuery = e.target.value || '';
                renderTripsList(state.cachedTrips);
            });
        }
        if ($('trip-date-filter')) {
            $('trip-date-filter').addEventListener('change', (e) => {
                state.tripDateFilter = e.target.value || 'all';
                renderTripsList(state.cachedTrips);
            });
        }
        if ($('btn-clear-trip-overlay')) {
            $('btn-clear-trip-overlay').addEventListener('click', () => {
                clearRecordedTripLayer();
                showToast('Recorded route track hidden');
            });
        }
        if ($('btn-clear-trips')) {
            $('btn-clear-trips').addEventListener('click', () => {
                if (!state.cachedTrips.length) {
                    showToast('No recorded trips to clear');
                    return;
                }
                requestTripsConfirm({
                    text: `Clear all ${state.cachedTrips.length} recorded trips?`,
                    confirmLabel: 'Clear All',
                    onConfirm: async () => {
                        await mapStore.clearTrips();
                        clearRecordedTripLayer();
                        state.expandedTripId = null;
                        await refreshTripsModal();
                        showToast('Trip history cleared');
                    }
                });
            });
        }
        if ($('btn-trips-confirm-no')) {
            $('btn-trips-confirm-no').addEventListener('click', clearTripsConfirm);
        }
        if ($('btn-trips-confirm-yes')) {
            $('btn-trips-confirm-yes').addEventListener('click', async () => {
                const pending = state.pendingTripsConfirm;
                clearTripsConfirm();
                if (pending && typeof pending.onConfirm === 'function') {
                    await pending.onConfirm();
                }
            });
        }
        if ($('btn-export-trips-csv')) {
            $('btn-export-trips-csv').addEventListener('click', () => {
                if (!window.XMapsTripHistory) return;
                const toExport = window.XMapsTripHistory.filterTrips(state.cachedTrips, {
                    query: state.tripQuery,
                    dateFilter: state.tripDateFilter
                });
                if (!toExport.length) {
                    showToast('No recorded trips to export');
                    return;
                }
                const csv = window.XMapsTripHistory.tripsToCsv(toExport);
                const stamp = new Date().toISOString().slice(0, 10);
                downloadTextFile(`xmaps-trips-${stamp}.csv`, 'text/csv;charset=utf-8', csv);
                showToast(`Exported ${toExport.length} trip(s) to CSV`);
            });
        }
        if ($('setting-trip-recording')) {
            $('setting-trip-recording').addEventListener('change', (e) => {
                const next = mapStore.setTripSettings({ recordingEnabled: Boolean(e.target.checked) });
                if (!next.recordingEnabled) {
                    state.tripSession = null;
                    persistNavigation().catch(() => {});
                }
                showToast(next.recordingEnabled ? 'Trip recording enabled' : 'Trip recording disabled');
            });
        }
        if ($('setting-trip-retention')) {
            $('setting-trip-retention').addEventListener('change', async (e) => {
                const next = mapStore.setTripSettings({ retentionDays: Number(e.target.value) });
                try {
                    const pruned = await mapStore.pruneExpiredTrips();
                    await refreshTripsModal();
                    showToast(pruned.length > 0 ? `Retention updated (${pruned.length} expired trip(s) removed)` : `Retention set to ${next.retentionDays || 'Unlimited'} days`);
                } catch { showToast('Unable to remove expired trips; please retry.'); }
            });
        }
        document.querySelectorAll('.saved-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => renderSavedModal(btn.dataset.savedFilter || 'all'));
        });
        if ($('saved-search-input')) {
            $('saved-search-input').addEventListener('input', (e) => {
                state.savedSearchQuery = e.target.value || '';
                renderSavedModal();
            });
        }
        if ($('saved-sort-select')) {
            $('saved-sort-select').addEventListener('change', (e) => {
                state.savedSortBy = e.target.value || 'recent';
                renderSavedModal();
            });
        }
        if ($('btn-create-collection')) {
            $('btn-create-collection').addEventListener('click', () => {
                const name = $('collection-name-input') ? $('collection-name-input').value.trim() : '';
                const icon = $('collection-icon-select') ? $('collection-icon-select').value : 'bookmark';
                try {
                    const col = mapStore.createCollection({ name, icon });
                    if ($('collection-name-input')) $('collection-name-input').value = '';
                    state.activeCollectionId = col.id;
                    renderSavedModal('collections');
                    showToast(`Created list ${col.name}`);
                } catch (err) {
                    showToast(err.message || 'Collection error');
                }
            });
        }
        if ($('btn-import-saved') && $('saved-import-file')) {
            $('btn-import-saved').addEventListener('click', () => {
                if (typeof $('saved-import-file').click === 'function') $('saved-import-file').click();
            });
            $('saved-import-file').addEventListener('change', async (e) => {
                const file = e.target?.files?.[0];
                if (!file) return;
                try {
                    if (file.size > window.XMapsCollectionsIo.MAX_IMPORT_CHARS) throw new Error('Import file is too large');
                    const text = await file.text();
                    previewPlacesImportText(text, file.name);
                } catch (err) {
                    showToast(err.message || 'Invalid places file');
                }
            });
        }
        if ($('btn-confirm-import')) {
            $('btn-confirm-import').addEventListener('click', () => commitPendingImport());
        }
        if ($('btn-cancel-import')) {
            $('btn-cancel-import').addEventListener('click', () => {
                state.pendingImportPreview = null;
                if ($('saved-import-preview')) $('saved-import-preview').classList.add('hidden');
            });
        }
        if ($('btn-export-saved-geojson')) $('btn-export-saved-geojson').addEventListener('click', () => exportSavedPlacesFormat('geojson'));
        if ($('btn-export-saved-gpx')) $('btn-export-saved-gpx').addEventListener('click', () => exportSavedPlacesFormat('gpx'));
        if ($('btn-export-saved-csv')) $('btn-export-saved-csv').addEventListener('click', () => exportSavedPlacesFormat('csv'));
        $('btn-clear-recent').addEventListener('click', () => {
            mapStore.clearRecentDestinations();
            mapStore.clearRecentSearches();
            renderSavedModal('recent');
            showToast('Recent history cleared');
        });
        $('btn-save-rename').addEventListener('click', () => {
            if (!state.renameTargetId) return;
            const nextName = $('saved-rename-input').value.trim();
            if (!nextName) {
                showToast('Enter a valid name');
                return;
            }
            const updated = mapStore.renameSavedPlace(state.renameTargetId, nextName);
            state.renameTargetId = null;
            $('saved-rename-bar').classList.add('hidden');
            if (updated) {
                updateAnchorShortcuts();
                updateSavedPlaceButton();
                renderSavedModal();
                showToast(`Renamed to ${updated.name}`);
            }
        });
        $('btn-cancel-rename').addEventListener('click', () => {
            state.renameTargetId = null;
            $('saved-rename-bar').classList.add('hidden');
        });

        document.querySelectorAll('.radius-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                state.selectedRadius = parseInt(chip.dataset.radius, 10) || 2000;
                document.querySelectorAll('.radius-chip').forEach(c => c.classList.toggle('active', c === chip));
                $('offline-est-size').textContent = `~${formatBytes(mapStore.estimateRegionSizeBytes(state.selectedRadius))}`;
            });
        });

        $('btn-download-region').addEventListener('click', () => {
            const center = state.offlinePickCenter
                ? { lat: state.offlinePickCenter.lat, lng: state.offlinePickCenter.lon }
                : map.getCenter();
            const customName = $('offline-region-name').value.trim();
            startRegionDownload(center.lat, center.lng, customName, state.selectedRadius);
        });
        $('btn-cancel-download').addEventListener('click', () => {
            if (state.activeDownloadRegionId) mapStore.cancelDownload(state.activeDownloadRegionId);
            if (state.dlAbortController) state.dlAbortController.abort();
        });
        $('btn-clear-tile-cache').addEventListener('click', () => {
            requestOfflineConfirm({
                text: 'Clear all temporary cached map tiles?',
                confirmLabel: 'Clear',
                onConfirm: async () => {
                    await mapStore.clearTileCache();
                    await refreshOfflineModal();
                    showToast('Temporary tile cache cleared');
                }
            });
        });
        if ($('offline-quota-select')) {
            $('offline-quota-select').addEventListener('change', async (e) => {
                const nextQuota = parseInt(e.target.value, 10);
                if (Number.isFinite(nextQuota)) {
                    await mapStore.setTotalQuotaBytes(nextQuota);
                    await refreshOfflineModal();
                    showToast(`Offline limit set to ${formatBytes(nextQuota)}`);
                }
            });
        }
        if ($('btn-select-on-map')) {
            $('btn-select-on-map').addEventListener('click', () => {
                state.selectingOnMap = true;
                state.pickTarget = 'offline_center';
                $('offline-modal').classList.add('hidden');
                showToast('Tap map to choose offline region center');
            });
        }
        if ($('btn-toggle-coverage')) {
            $('btn-toggle-coverage').addEventListener('click', async () => {
                state.showCoverageOverlay = !state.showCoverageOverlay;
                await refreshOfflineModal();
            });
        }
        if ($('btn-offline-confirm-no')) {
            $('btn-offline-confirm-no').addEventListener('click', clearOfflineConfirm);
        }
        if ($('btn-offline-confirm-yes')) {
            $('btn-offline-confirm-yes').addEventListener('click', async () => {
                const pending = state.pendingOfflineConfirm;
                clearOfflineConfirm();
                if (pending && typeof pending.onConfirm === 'function') {
                    await pending.onConfirm();
                }
            });
        }
        if ($('btn-offline-save-rename')) {
            $('btn-offline-save-rename').addEventListener('click', async () => {
                if (!state.offlineRenameId) return;
                const nextName = $('offline-rename-input').value.trim();
                if (!nextName) {
                    showToast('Enter a valid name');
                    return;
                }
                try {
                    const updated = await mapStore.renameRegion(state.offlineRenameId, nextName);
                    state.offlineRenameId = null;
                    $('offline-rename-bar').classList.add('hidden');
                    await refreshOfflineModal();
                    showToast(`Renamed to ${updated.name}`);
                } catch (err) {
                    showToast(err.message || 'Rename failed');
                }
            });
        }
        if ($('btn-offline-cancel-rename')) {
            $('btn-offline-cancel-rename').addEventListener('click', () => {
                state.offlineRenameId = null;
                $('offline-rename-bar').classList.add('hidden');
            });
        }

        $('btn-open-settings').addEventListener('click', () => {
            syncDiagnostics(state.lastEstimate);
            $('settings-modal').classList.remove('hidden');
        });
        $('btn-close-settings').addEventListener('click', () => {
            $('settings-modal').classList.add('hidden');
            setActiveBottomTab('explore');
        });

        if ($('pref-fastest')) $('pref-fastest').addEventListener('click', () => updateRoutePrefs({ preference: 'fastest' }));
        if ($('pref-shortest')) $('pref-shortest').addEventListener('click', () => updateRoutePrefs({ preference: 'shortest' }));
        if ($('pref-avoid-tolls')) $('pref-avoid-tolls').addEventListener('click', () => updateRoutePrefs({ avoidTolls: !state.routePrefs.avoidTolls }));
        if ($('pref-avoid-highways')) $('pref-avoid-highways').addEventListener('click', () => updateRoutePrefs({ avoidHighways: !state.routePrefs.avoidHighways }));
        if ($('pref-avoid-ferries')) $('pref-avoid-ferries').addEventListener('click', () => updateRoutePrefs({ avoidFerries: !state.routePrefs.avoidFerries }));
        if ($('pref-avoid-strict')) $('pref-avoid-strict').addEventListener('click', () => updateRoutePrefs({ avoidMode: state.routePrefs.avoidMode === 'strict' ? 'penalty' : 'strict' }));
        if ($('setting-theme')) {
            $('setting-theme').addEventListener('change', (e) => {
                setThemeMode(e.target.value);
            });
        }
        document.querySelectorAll('.theme-option').forEach(btn => {
            btn.addEventListener('click', () => {
                setThemeMode(btn.dataset.themeMode);
            });
        });
        if ($('setting-overspeed-visual')) {
            $('setting-overspeed-visual').addEventListener('change', (e) => {
                updateSpeedPrefs({ enabled: e.target.checked });
            });
        }
        if ($('setting-overspeed-audio')) {
            $('setting-overspeed-audio').addEventListener('change', (e) => {
                updateSpeedPrefs({ audioAlert: e.target.checked });
            });
        }
        if ($('setting-overspeed-tolerance')) {
            $('setting-overspeed-tolerance').addEventListener('change', (e) => {
                updateSpeedPrefs({ toleranceKmh: Number(e.target.value) });
            });
        }
        $('setting-units').addEventListener('change', (e) => {
            state.units = e.target.value;
            saveSettings();
        });
        $('setting-voice').addEventListener('change', async (e) => {
            state.voiceEnabled = e.target.checked;
            saveSettings();
            updateVoiceIcons();
            const tts = window.Capacitor?.Plugins?.XMapsTts;
            if (tts?.setMuted) await tts.setMuted({ muted: !state.voiceEnabled }).catch(() => {});
            if (!state.voiceEnabled) silenceSpeech();
            else if (tts) await selectVoice();
            if (state.uiMode === 'nav' && state.nav) {
                const s = RouteProgress.summary(state.nav.index, state.nav.appearance, state.navMode);
                syncBackgroundNotification(s.maneuverIdx, s.distToManeuver, s.remaining, s.remainingDuration, state.lastEstimate, true);
            }
        });
        if ($('btn-find-ev-chargers')) {
            $('btn-find-ev-chargers').addEventListener('click', () => findEvChargersAlongRoute());
        }
        if ($('setting-fuel-type')) $('setting-fuel-type').addEventListener('change', (e) => updateVehicleProfile({ fuelType: e.target.value }));
        if ($('setting-currency')) $('setting-currency').addEventListener('change', (e) => updateVehicleProfile({ currency: e.target.value }));
        if ($('setting-efficiency')) $('setting-efficiency').addEventListener('change', (e) => updateVehicleProfile({ efficiencyKmPerUnit: e.target.value }));
        if ($('setting-fuel-price')) $('setting-fuel-price').addEventListener('change', (e) => updateVehicleProfile({ fuelPricePerUnit: e.target.value }));
        if ($('setting-ev-battery')) $('setting-ev-battery').addEventListener('change', (e) => updateVehicleProfile({ batteryCapacityKwh: e.target.value }));
        if ($('setting-ev-soc')) $('setting-ev-soc').addEventListener('change', (e) => updateVehicleProfile({ currentSocPct: e.target.value }));
        if ($('setting-ev-min-soc')) $('setting-ev-min-soc').addEventListener('change', (e) => updateVehicleProfile({ minArrivalSocPct: e.target.value }));
        if ($('setting-ev-connector')) $('setting-ev-connector').addEventListener('change', (e) => updateVehicleProfile({ connectorType: e.target.value }));
        if ($('setting-traffic-enabled')) $('setting-traffic-enabled').addEventListener('change', (e) => updateTrafficConfig({ enabled: e.target.checked }));
        if ($('setting-traffic-endpoint')) $('setting-traffic-endpoint').addEventListener('change', (e) => updateTrafficConfig({ endpointUrl: e.target.value }));
        if ($('setting-traffic-apikey')) $('setting-traffic-apikey').addEventListener('change', (e) => updateTrafficConfig({ apiKey: e.target.value }));
        if ($('btn-accept-faster-route')) {
            $('btn-accept-faster-route').addEventListener('click', () => {
                if (Number.isInteger(state.fasterRouteCandidate)) {
                    const nextIdx = state.fasterRouteCandidate;
                    state.fasterRouteCandidate = null;
                    if ($('traffic-faster-bar')) $('traffic-faster-bar').classList.add('hidden');
                    selectRouteOption(nextIdx);
                    showToast(`Switched to faster route ${nextIdx + 1}`);
                }
            });
        }
        if ($('btn-dismiss-faster-route')) {
            $('btn-dismiss-faster-route').addEventListener('click', () => {
                state.fasterRouteCandidate = null;
                if ($('traffic-faster-bar')) $('traffic-faster-bar').classList.add('hidden');
            });
        }
        if ($('setting-offline-auto-update')) {
            $('setting-offline-auto-update').addEventListener('change', (e) => {
                mapStore.setOfflineUpdatePrefs({ autoUpdateEnabled: e.target.checked });
            });
        }
        if ($('setting-offline-wifi-only')) {
            $('setting-offline-wifi-only').addEventListener('change', (e) => {
                mapStore.setOfflineUpdatePrefs({ wifiOnly: e.target.checked });
            });
        }
        if ($('setting-offline-update-days')) {
            $('setting-offline-update-days').addEventListener('change', async (e) => {
                mapStore.setOfflineUpdatePrefs({ maxAgeDays: Number(e.target.value) });
                await refreshOfflineModal();
            });
        }
        if ($('btn-check-region-updates')) {
            $('btn-check-region-updates').addEventListener('click', async () => {
                const res = await runSafeAutoOfflineUpdates(true);
                if (res.skipped) showToast(`Update skipped: ${res.reason}`);
                else showToast(`Updated ${res.updatedIds.length} region(s)${res.failedIds.length ? `, ${res.failedIds.length} failed` : ''}`);
                await refreshOfflineModal();
            });
        }
        if ($('setting-app-lang')) {
            $('setting-app-lang').addEventListener('change', (e) => {
                applyAppLanguage(e.target.value, true);
            });
        }
        if ($('setting-tts-voice')) {
            $('setting-tts-voice').addEventListener('change', async (e) => {
                voicePrefs.voiceId = e.target.value || '';
                persistVoicePrefs();
                if (voicePrefs.voiceId && window.Capacitor?.Plugins?.XMapsTts) {
                    await window.Capacitor.Plugins.XMapsTts.setVoice({ voiceId: voicePrefs.voiceId }).catch(() => {});
                }
            });
        }
        if ($('btn-tts-preview')) {
            $('btn-tts-preview').addEventListener('click', () => {
                const phrase = window.xmapsI18n.previewTts();
                showToast(phrase);
            });
        }
        $('setting-step-length').addEventListener('change', (e) => {
            const val = parseFloat(e.target.value);
            if (Number.isFinite(val)) {
                state.stepLength = Math.min(1.1, Math.max(0.4, val));
                e.target.value = state.stepLength.toFixed(2);
                saveSettings();
                if (engine) engine.stepLength = state.stepLength;
            }
        });
        $('setting-sim-outage').addEventListener('change', (e) => {
            if (engine) engine.setGnssOutage(e.target.checked);
        });

        $('btn-grant-location').addEventListener('click', async () => {
            const plugin = window.Capacitor?.Plugins?.XMapsNative;
            if (plugin) {
                await plugin.requestLocationPermission();
                await checkPermissionsAndCapabilities();
                if (engine) await engine.start(state.navMode === 'walking' ? 'walking' : 'vehicle', state.stepLength);
            }
        });
        $('btn-open-app-settings').addEventListener('click', async () => {
            const plugin = window.Capacitor?.Plugins?.XMapsNative;
            if (plugin) await plugin.openAppSettings();
        });

        window.addEventListener('online', () => updateNetworkBadge(true));
        window.addEventListener('offline', () => updateNetworkBadge(false));
        if (typeof window.matchMedia === 'function') {
            const mq = window.matchMedia('(prefers-color-scheme: dark)');
            const onMediaChange = () => {
                if (state.themeMode === 'auto') resolveAndApplyTheme(false);
            };
            if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMediaChange);
            else if (typeof mq.addListener === 'function') mq.addListener(onMediaChange);
        }
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                if (state.uiMode === 'nav') {
                    persistNavigation();
                } else if (engine) {
                    engine.setBackgroundPaused(true);
                    engine.setPowerProfile('idle');
                }
            } else {
                if (engine) {
                    engine.setBackgroundPaused(false);
                    engine.setPowerProfile(state.uiMode === 'nav' ? 'nav' : 'explore');
                }
                checkPermissionsAndCapabilities();
                if (state.themeMode === 'auto') resolveAndApplyTheme(false);
            }
        });

        window.__xmapsHandleBack = () => {
            if ($('layers-sheet') && !$('layers-sheet').classList.contains('hidden')) {
                $('layers-sheet').classList.add('hidden');
                return true;
            }
            if ($('offline-confirm-bar') && !$('offline-confirm-bar').classList.contains('hidden')) {
                clearOfflineConfirm();
                return true;
            }
            if ($('offline-rename-bar') && !$('offline-rename-bar').classList.contains('hidden')) {
                state.offlineRenameId = null;
                $('offline-rename-bar').classList.add('hidden');
                return true;
            }
            if ($('saved-rename-bar') && !$('saved-rename-bar').classList.contains('hidden')) {
                state.renameTargetId = null;
                $('saved-rename-bar').classList.add('hidden');
                return true;
            }
            if ($('voice-confirm-bar') && !$('voice-confirm-bar').classList.contains('hidden')) {
                clearVoiceEndConfirm();
                return true;
            }
            if ($('voice-modal') && !$('voice-modal').classList.contains('hidden')) {
                closeVoiceModal();
                return true;
            }
            if ($('trips-confirm-bar') && !$('trips-confirm-bar').classList.contains('hidden')) {
                clearTripsConfirm();
                return true;
            }
            if ($('trips-modal') && !$('trips-modal').classList.contains('hidden')) {
                $('trips-modal').classList.add('hidden');
                setActiveBottomTab('explore');
                return true;
            }
            if ($('offline-modal') && !$('offline-modal').classList.contains('hidden')) {
                $('offline-modal').classList.add('hidden');
                setActiveBottomTab('explore');
                return true;
            }
            if ($('saved-modal') && !$('saved-modal').classList.contains('hidden')) {
                $('saved-modal').classList.add('hidden');
                setActiveBottomTab('explore');
                return true;
            }
            if ($('search-modal') && !$('search-modal').classList.contains('hidden')) {
                state.assignAnchorRole = null;
                $('search-modal').classList.add('hidden');
                return true;
            }
            if ($('settings-modal') && !$('settings-modal').classList.contains('hidden')) {
                $('settings-modal').classList.add('hidden');
                setActiveBottomTab('explore');
                return true;
            }
            if (state.selectingOnMap) {
                state.selectingOnMap = false;
                state.pickTarget = 'destination';
                return true;
            }
            if (state.uiMode === 'route') {
                setUiMode(state.selectedDest ? 'destination' : 'explore');
                return true;
            }
            if (state.uiMode === 'destination') {
                setUiMode('explore');
                return true;
            }
            return false;
        };
    }

    async function bootstrap() {
        loadSettings();
        initMap();
        bindDraggableSheet();
        bindEvents();

        engine = new XMapsNavEngine({
            update: handleEngineUpdate,
            modelReady: () => {
                $('pill-ai').classList.add('ai-ready');
                $('pill-ai-text').textContent = 'AI Ready';
            },
            modelError: (err) => {
                $('pill-ai-text').textContent = 'AI Fallback';
                showToast(`AI model note: ${err.error || 'using EKF fallback'}`);
            }
        });

        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        if (plugin) {
            plugin.addListener('networkChange', (ev) => updateNetworkBadge(ev.online));
            plugin.addListener('carCommand', (ev) => handleAndroidAutoCommand(ev));
            plugin.addListener('providerState', (ev) => {
                state.gpsProviderEnabled = Boolean(ev?.enabled);
                if (state.nav) state.nav.interrupted = !state.gpsProviderEnabled;
                if (state.uiMode === 'nav' && state.nav) {
                    const s = RouteProgress.summary(state.nav.index, state.nav.appearance, state.navMode);
                    syncBackgroundNotification(s.maneuverIdx, s.distToManeuver, s.remaining, s.remainingDuration, state.lastEstimate, true);
                }
            });
            plugin.addListener('navigationCommand', async (ev) => {
                if (!ev) return;
                if (ev.action === 'toggleMute') {
                    state.voiceEnabled = !ev.muted;
                    $('setting-voice').checked = state.voiceEnabled;
                    saveSettings();
                    updateVoiceIcons();
                    if (!state.voiceEnabled) silenceSpeech();
                } else if (ev.action === 'end') {
                    await exitTurnByTurnNavigation();
                } else if (ev.action === 'interrupted') {
                    if (state.nav) state.nav.interrupted = true;
                    state.gpsProviderEnabled = false;
                    showToast('Location permission or service interrupted');
                }
            });
        }

        const voiceTask = (window.Capacitor?.Plugins?.XMapsTts && state.voiceEnabled)
            ? selectVoice()
            : Promise.resolve();
        const [, , , regions, previous] = await Promise.all([
            checkPermissionsAndCapabilities(),
            engine.initModel(),
            voiceTask,
            mapStore.listRegions({ validOnly: true }),
            mapStore.getNavigation('last_navigation'),
            mapStore.pruneExpiredTrips().catch(() => 0)
        ]);

        if (regions.length && regions[0].data) {
            activateLocalRegion(regions[0], false);
        }

        const restored = await restoreNavigation(previous);
        if (!restored) {
            await releaseNavigation(previous);
            const savedRoute = await mapStore.getActiveRoute();
            if (!state.selectedDest && !state.routes.length && savedRoute && savedRoute.destination && savedRoute.route) {
                state.selectedDest = savedRoute.destination;
                state.selectedOrigin = savedRoute.origin || null;
                if (Array.isArray(savedRoute.stops)) state.stops = mapStore.normalizeStopList(savedRoute.stops);
                if (savedRoute.optimizeStops !== undefined) state.optimizeStops = Boolean(savedRoute.optimizeStops);
                if (savedRoute.routePrefs) updateRoutePrefs(savedRoute.routePrefs, false);
                state.navMode = savedRoute.mode || 'driving';
                state.routes = Array.isArray(savedRoute.routes) && savedRoute.routes.length
                    ? savedRoute.routes
                    : [savedRoute.route];
                state.selectedRouteIdx = Number.isInteger(savedRoute.selectedRouteIdx) &&
                    savedRoute.selectedRouteIdx >= 0 &&
                    savedRoute.selectedRouteIdx < state.routes.length
                    ? savedRoute.selectedRouteIdx
                    : 0;
                renderRouteStopsList();
            }
            await engine.start('vehicle', state.stepLength);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }
})();
