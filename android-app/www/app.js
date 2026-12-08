(() => {
    const mapStore = new XMapsMapStore(50 * 1024 * 1024);
    const router = new NavigatorsRouter();
    let engine = null;
    let map = null;
    let baseLayer = null;
    let vectorGroup = null;
    let userMarker = null;
    let destMarker = null;
    let categoryGroup = null;
    let routeLines = [];

    const state = {
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
        layerMode: 'standard',
        activeTab: 'explore',
        uiMode: 'explore',
        pickTarget: 'destination',
        selectingOnMap: false,
        navFollowCamera: true,
        voiceEnabled: true,
        units: 'metric',
        stepLength: 0.7,
        navMode: 'driving',
        selectedDest: null,
        selectedOrigin: null,
        routes: [],
        selectedRouteIdx: 0,
        activeRoute: null,
        currentStepIdx: 0,
        lastSpokenStep: -1,
        selectedRadius: 2000,
        dlAbortController: null,
        activeLocalMap: null,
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

    const $ = (id) => document.getElementById(id);

    function loadSettings() {
        try {
            const raw = JSON.parse(localStorage.getItem('xmaps_prefs') || '{}');
            if (raw.units === 'imperial' || raw.units === 'metric') state.units = raw.units;
            if (typeof raw.voiceEnabled === 'boolean') state.voiceEnabled = raw.voiceEnabled;
            if (Number.isFinite(raw.stepLength)) state.stepLength = Math.min(1.1, Math.max(0.4, raw.stepLength));
        } catch (e) {
        }
        $('setting-units').value = state.units;
        $('setting-voice').checked = state.voiceEnabled;
        $('setting-step-length').value = state.stepLength.toFixed(2);
        updateVoiceIcons();
    }

    function saveSettings() {
        localStorage.setItem('xmaps_prefs', JSON.stringify({
            units: state.units,
            voiceEnabled: state.voiceEnabled,
            stepLength: state.stepLength
        }));
    }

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
                        tile.style.background = '#E8ECEF';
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
                        tile.style.background = '#E8ECEF';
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
        if (vectorGroup) {
            map.removeLayer(vectorGroup);
            vectorGroup = null;
        }
        const lm = state.activeLocalMap;
        if (!lm || !lm.data || !Array.isArray(lm.data.roads)) return;
        if (state.layerMode !== 'vector' && state.online) return;

        const renderer = L.canvas({ padding: 0.5 });
        const layers = lm.data.roads.map(road => {
            return L.polyline(road.points.map(p => lm.toLatLon(p)), {
                renderer,
                color: '#5F6368',
                weight: 2.5,
                opacity: 0.85
            });
        });
        vectorGroup = L.featureGroup(layers).addTo(map);
        if (state.layerMode === 'vector') vectorGroup.bringToFront();
        else vectorGroup.bringToBack();
    }

    function initMap() {
        map = L.map('map', {
            zoomControl: false,
            attributionControl: true,
            center: [28.6139, 77.2090],
            zoom: 14
        });
        applyMapLayer('standard');

        map.on('click', (e) => {
            $('layers-sheet').classList.add('hidden');
            if (state.uiMode === 'nav') return;
            const { lat, lng } = e.latlng;
            if (state.selectingOnMap) {
                state.selectingOnMap = false;
                if (state.pickTarget === 'origin') {
                    state.selectedOrigin = { name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lon: lng };
                    openRouteSelection(false);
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
        const deg = Number.isFinite(headingRad) ? (headingRad * 180 / Math.PI) : 0;
        const isDr = gnssState === 'DEAD_RECKONING' || gnssState === 'GNSS_DEGRADED' || gnssState === 'REACQUIRING';
        const accuracy = Number.isFinite(positionError) ? Math.round(Math.min(500, Math.max(8, positionError))) : 0;
        const html = `<div class="user-puck-wrap"><div class="user-puck-dot ${isDr ? 'dr' : ''}" style="transform:rotate(${deg.toFixed(1)}deg)"><div class="user-puck-heading"></div></div>${isDr ? `<div class="user-puck-uncertainty" style="width:${accuracy}px;height:${accuracy}px"></div><div class="user-puck-uncertainty-label">±${accuracy} m</div>` : ''}</div>`;

        if (!userMarker) {
            const icon = L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] });
            userMarker = L.marker([lat, lon], { icon, zIndexOffset: 900 }).addTo(map);
            map.setView([lat, lon], Math.max(map.getZoom(), 16));
        } else {
            userMarker.setLatLng([lat, lon]);
            if (userMarker._xmapsHtml !== html) {
                userMarker._xmapsHtml = html;
                userMarker.setIcon(L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] }));
            }
        }
    }

    function renderStatusBanner(gnssState, payload) {
        const banner = $('status-banner');
        const title = $('status-banner-title');
        const detail = $('status-banner-detail');

        if (payload && !payload.has_imu && (gnssState === 'DEAD_RECKONING' || gnssState === 'GNSS_DEGRADED')) {
            banner.classList.remove('hidden', 'reacquiring');
            title.textContent = 'GNSS Unavailable — Dead Reckoning Limited';
            detail.textContent = 'Device IMU sensors unavailable';
            return;
        }

        if (gnssState === 'DEAD_RECKONING') {
            banner.classList.remove('hidden', 'reacquiring');
            title.textContent = 'Dead Reckoning Active';
            detail.textContent = payload?.ai_active
                ? 'GNSS unavailable · AI + EKF velocity fusion'
                : 'GNSS unavailable · Inertial EKF prediction';
            state.lastBannerState = gnssState;
            return;
        }

        if (gnssState === 'REACQUIRING') {
            banner.classList.remove('hidden');
            banner.classList.add('reacquiring');
            title.textContent = 'Reacquiring GNSS';
            detail.textContent = 'Validating satellite consistency before lock';
            state.lastBannerState = gnssState;
            return;
        }

        if (gnssState === 'GNSS_DEGRADED') {
            banner.classList.remove('hidden', 'reacquiring');
            title.textContent = 'Weak GNSS Signal';
            detail.textContent = 'Blending GPS with inertial prediction';
            state.lastBannerState = gnssState;
            return;
        }

        banner.classList.add('hidden');
        if (state.lastBannerState === 'REACQUIRING' && gnssState === 'NORMAL') {
            showToast('GNSS signal restored');
        }
        state.lastBannerState = gnssState;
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

    function handleEngineUpdate(payload) {
        if (!payload) return;
        state.lastEstimate = payload;
        if (state.nav && state.nav.stalePosition && payload.status === 'active' &&
            Number.isFinite(payload.estimated_lat) && Number.isFinite(payload.estimated_lon)) {
            state.nav.stalePosition = false;
            state.nav.interrupted = false;
        }
        const gState = payload.gnss_state || 'STANDBY';

        if (!isHidden()) {
            const pill = $('pill-gnss');
            const pillText = $('pill-gnss-text');
            pill.className = 'micro-pill';
            if (gState === 'NORMAL') {
                pill.classList.add('state-normal');
                pillText.textContent = 'GPS Lock';
            } else if (gState === 'DEAD_RECKONING' || gState === 'GNSS_DEGRADED') {
                pill.classList.add('state-dr');
                pillText.textContent = gState === 'DEAD_RECKONING' ? 'Dead Reckoning' : 'Weak GPS';
            } else if (gState === 'REACQUIRING') {
                pill.classList.add('state-reacq');
                pillText.textContent = 'Reacquiring';
            } else {
                pill.classList.add('state-standby');
                pillText.textContent = payload.status === 'waiting_for_gnss' ? 'Searching GPS' : 'GPS Standby';
            }

            const aiPill = $('pill-ai');
            const aiText = $('pill-ai-text');
            if (payload.ai_active) {
                aiPill.classList.add('ai-ready');
                aiText.textContent = 'AI Active';
            } else if (payload.ai_status === 'ONNX_READY' || payload.ai_status === 'BUFFERING') {
                aiPill.classList.add('ai-ready');
                aiText.textContent = payload.ai_status === 'BUFFERING'
                    ? `AI ${payload.buffered_samples || 0}/${payload.window_size || 200}`
                    : 'AI Ready';
            } else if (payload.ai_status === 'NO_IMU') {
                aiPill.classList.remove('ai-ready');
                aiText.textContent = 'No IMU';
            } else {
                aiPill.classList.remove('ai-ready');
                aiText.textContent = engine && engine.session ? 'AI Ready' : 'AI Fallback';
            }

            $('diag-gnss-state').textContent = gState;
            $('diag-nav-mode').textContent = payload.nav_mode || payload.status || 'standby';
            $('diag-ai-status').textContent = payload.ai_status || (engine?.session ? 'READY' : 'FALLBACK');
            $('diag-imu-status').textContent = payload.has_imu === false ? 'Missing / Denied' : 'Active (10 Hz)';
            $('diag-zupt-map').textContent = `${payload.zupt_active ? 'ZUPT' : 'Moving'} · ${payload.map_matched ? 'Map-Matched' : 'Free'}`;

            renderStatusBanner(gState, payload);
        }

        if (Number.isFinite(payload.estimated_lat) && Number.isFinite(payload.estimated_lon)) {
            state.lastFix = { lat: payload.estimated_lat, lon: payload.estimated_lon };
            if (!isHidden()) {
                updateUserPuck(payload.estimated_lat, payload.estimated_lon, payload.heading, gState, payload.position_error);
                if (!state.activeLocalMap) {
                    loadMatchingOfflineRegion(payload.estimated_lat, payload.estimated_lon);
                }
            }
            if (state.uiMode === 'nav' && state.nav) {
                updateActiveNavigationProgress(payload);
            }
        } else if (state.uiMode === 'nav' && state.nav && state.activeRoute) {
            const summary = RouteProgress.summary(state.nav.index, state.nav.appearance, state.navMode);
            syncBackgroundNotification(summary.maneuverIdx, summary.distToManeuver, summary.remaining, summary.remainingDuration, payload, true);
        }
    }

    async function loadMatchingOfflineRegion(lat, lon) {
        const regions = await mapStore.listRegions();
        for (const reg of regions) {
            if (!reg.data || !reg.bbox) continue;
            const [s, w, n, e] = reg.bbox;
            if (lat >= s && lat <= n && lon >= w && lon <= e) {
                activateLocalRegion(reg, false);
                return;
            }
        }
    }

    function activateLocalRegion(regionRecord, centerMap = true) {
        try {
            const lm = new LocalMap(regionRecord.data);
            state.activeLocalMap = lm;
            if (engine) engine.setLocalMap(lm);
            drawOfflineVectorOverlay();
            if (centerMap && map) lm.centerView(map);
        } catch (e) {
            showToast('Failed to load offline region');
        }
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
        destMarker = L.marker([lat, lon]).addTo(map);
        map.panTo([lat, lon], { animate: true });

        $('dest-title').textContent = state.selectedDest.name;
        $('dest-subtitle').textContent = subtitle;
        const origin = getCurrentOrigin();
        const dist = origin ? haversineMeters(origin.lat, origin.lon, lat, lon) : NaN;
        $('dest-distance').textContent = Number.isFinite(dist) ? `${formatDistance(dist)} away` : 'Selected point';
        const coordStr = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
        $('dest-coords').textContent = coordStr;
        $('dest-expanded-coords').textContent = coordStr;

        const covered = state.activeLocalMap && state.activeLocalMap.contains(lat, lon);
        $('dest-offline-coverage').textContent = covered ? 'Covered by offline map' : 'Not downloaded';

        updateSavedPlaceButton();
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
    }

    function setUiMode(mode) {
        state.uiMode = mode;
        document.body.classList.remove('mode-explore', 'mode-route', 'mode-nav', 'has-sheet');
        document.body.classList.add(`mode-${mode === 'destination' ? 'explore' : mode}`);

        $('top-search-bar').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('route-top-card').classList.toggle('hidden', mode !== 'route');
        $('nav-maneuver-banner').classList.toggle('hidden', mode !== 'nav');
        $('destination-sheet').classList.toggle('hidden', mode !== 'destination');
        $('route-sheet').classList.toggle('hidden', mode !== 'route');
        $('active-nav-bar').classList.toggle('hidden', mode !== 'nav');
        $('bottom-nav').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('bottom-fabs').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('map-controls').classList.toggle('hidden', mode === 'route' || mode === 'nav');
        $('btn-nav-recenter').classList.toggle('hidden', mode !== 'nav' || state.navFollowCamera);

        if (mode === 'destination') {
            document.body.classList.add('has-sheet');
        }
        if (mode !== 'route' && mode !== 'nav') {
            clearRouteLines();
        }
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
        setUiMode('route');

        if (!origin || !dest || !recalculate) {
            $('route-status-text').textContent = dest ? 'Tap a route or switch travel mode' : 'Choose a destination to route';
            return;
        }
        await computeRoutes();
    }

    function clearRouteLines() {
        for (const line of routeLines) {
            if (map && map.hasLayer(line)) map.removeLayer(line);
        }
        routeLines = [];
    }

    async function computeRoutes() {
        const origin = getCurrentOrigin();
        const dest = state.selectedDest;
        if (!origin || !dest) return;

        $('route-status-text').textContent = state.online ? 'Finding routes...' : 'Computing offline A* route...';
        $('route-alternatives-list').innerHTML = '';
        $('btn-start-navigation').disabled = true;
        clearRouteLines();

        try {
            const result = await router.route(
                origin.lat, origin.lon, dest.lat, dest.lon,
                state.activeLocalMap,
                { mode: state.navMode, isOnline: state.online, forceOffline: !state.online }
            );
            if (!result || !result.success) {
                throw new Error(result?.error || 'No route found for current coverage');
            }
            state.routes = Array.isArray(result.routes) && result.routes.length ? result.routes : [result];
            state.selectedRouteIdx = 0;

            const activeEta = formatDuration(state.routes[0].duration_s);
            if (state.navMode === 'driving') $('drive-tab-eta').textContent = `(${activeEta})`;
            else $('walk-tab-eta').textContent = `(${activeEta})`;

            renderRouteOptions();
            drawRoutePolylines();
            fitRouteBounds(state.routes[0].coordinates);
            $('btn-start-navigation').disabled = false;
            $('route-status-text').textContent = state.routes[0].source === 'osrm_online'
                ? 'Online road route ready'
                : 'Offline A* road route ready';

            await mapStore.saveActiveRoute({
                origin,
                destination: dest,
                mode: state.navMode,
                routes: state.routes.map(({ _index, ...rest }) => rest),
                selectedRouteIdx: state.selectedRouteIdx,
                route: state.routes[state.selectedRouteIdx]
            });
        } catch (err) {
            $('route-status-text').textContent = err.message || 'No route found for current coverage';
            showToast($('route-status-text').textContent);
        }
    }

    function renderRouteOptions() {
        const container = $('route-alternatives-list');
        container.innerHTML = '';
        state.routes.forEach((r, idx) => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = `route-alt-card ${idx === state.selectedRouteIdx ? 'selected' : ''}`;
            const label = r.source === 'osrm_online'
                ? (idx === 0 ? 'Fastest route' : `Alternative ${idx}`)
                : 'Offline road route (A*)';
            card.innerHTML = `
                <div>
                    <div class="route-alt-title">${formatDuration(r.duration_s)}</div>
                    <div class="route-alt-sub">${label} · ${r.steps?.length || 0} maneuvers</div>
                </div>
                <div class="dest-meta-chip">${formatDistance(r.distance_m)}</div>
            `;
            card.addEventListener('click', () => {
                state.selectedRouteIdx = idx;
                renderRouteOptions();
                drawRoutePolylines();
                const chosen = state.routes[idx];
                if (chosen && state.selectedDest) {
                    mapStore.saveActiveRoute({
                        origin: getCurrentOrigin(),
                        destination: state.selectedDest,
                        mode: state.navMode,
                        routes: state.routes.map(({ _index, ...rest }) => rest),
                        selectedRouteIdx: idx,
                        route: chosen
                    }).catch(() => {});
                }
            });
            container.appendChild(card);
        });
    }

    function drawRoutePolylines() {
        clearRouteLines();
        state.routes.forEach((r, idx) => {
            if (!Array.isArray(r.coordinates) || !r.coordinates.length) return;
            const selected = idx === state.selectedRouteIdx;
            const line = L.polyline(r.coordinates, {
                color: selected ? '#1A73E8' : '#9AA0A6',
                weight: selected ? 6 : 4,
                opacity: selected ? 0.92 : 0.7
            }).addTo(map);
            if (selected) line.bringToFront();
            routeLines.push(line);
        });
    }

    function fitRouteBounds(coords) {
        if (!map || !Array.isArray(coords) || coords.length < 2) return;
        map.fitBounds(L.latLngBounds(coords), { padding: [70, 180] });
    }

    async function startTurnByTurnNavigation() {
        const chosen = state.routes[state.selectedRouteIdx];
        if (!chosen || !NavigatorsRouter.isValid(chosen, null, state.selectedDest)) {
            showToast('Selected route is invalid');
            return;
        }
        state.activeRoute = chosen;
        state.nav = newNavigation(chosen, null);
        state.gpsProviderEnabled = true;
        voice.reset();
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
        state.activeRoute = null;
        state.nav = null;
        state.navFollowCamera = true;
        state.gpsProviderEnabled = true;
        setRerouting(false);
        if (!options.preserveSpeech) silenceSpeech();
        const plugin = window.Capacitor?.Plugins?.XMapsNative;
        if (plugin?.stopBackgroundNavigation) {
            await plugin.stopBackgroundNavigation().catch(() => {});
        }
        await mapStore.releaseCorridors();
        await mapStore.clearNavigation('last_navigation');
        await mapStore.clearActiveRoute();
        setUiMode('explore');
        if (engine && engine.navigationMode !== 'vehicle') {
            await engine.start('vehicle', state.stepLength);
        }
    }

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
        speakText('You have arrived at your destination');
        showToast('Arrived at destination');
        exitTurnByTurnNavigation({ preserveSpeech: true });
    }

    function renderActiveStep(stepIdx, distToManeuver, remDist, remDur, speedMps, progress) {
        const route = state.activeRoute;
        if (!route) return;
        const steps = route.steps || [];
        const step = steps[stepIdx];
        const nextStep = steps[stepIdx + 1];
        $('nav-step-distance').textContent = step && step.type === 'arrive' ? 'Destination' : formatDistance(distToManeuver);
        $('nav-step-instruction').textContent = step ? step.instruction : 'Continue along route';
        $('nav-maneuver-icon').innerHTML = maneuverIcon(step);

        if (nextStep) {
            $('nav-next-step-strip').classList.remove('hidden');
            $('nav-next-step-text').textContent = nextStep.instruction;
        } else {
            $('nav-next-step-strip').classList.add('hidden');
        }

        $('nav-rem-time').textContent = formatDuration(remDur);
        const etaDate = new Date(Date.now() + Math.max(0, remDur) * 1000);
        const hh = String(etaDate.getHours()).padStart(2, '0');
        const mm = String(etaDate.getMinutes()).padStart(2, '0');
        $('nav-eta-clock').textContent = `ETA ${hh}:${mm}`;
        $('nav-rem-dist').textContent = `${formatDistance(remDist)} left`;
        const speedText = state.lastEstimate?.gnss_available && state.lastEstimate?.gnss_accuracy > 35 ? '~' : '';
        const kmh = Math.round((speedMps || 0) * 3.6);
        $('nav-live-speed').textContent = state.units === 'imperial' ? `${speedText}${Math.round(kmh * 0.621371)} mph` : `${speedText}${kmh} km/h`;

        const gState = state.lastEstimate?.gnss_state || 'STANDBY';
        $('nav-mode-badge').textContent = state.nav?.stalePosition ? 'Uncertain' : (gState === 'DEAD_RECKONING' ? 'DR + AI' : (gState === 'REACQUIRING' ? 'REACQ' : (state.online ? 'GPS' : 'Offline')));
        $('nav-progress-fill').style.width = `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`;
    }

    function maneuverIcon(step) {
        const v = 'viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"';
        if (!step) return `<svg ${v}><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>`;
        const type = String(step.type || 'turn').toLowerCase();
        const mod = String(step.modifier || '').toLowerCase();
        if (type === 'arrive' || type === 'destination') return `<svg ${v}><circle cx="12" cy="10" r="6"/><line x1="12" y1="16" x2="12" y2="22"/></svg>`;
        if (type === 'roundabout' || type === 'rotary' || type === 'exit_roundabout') return `<svg ${v}><circle cx="12" cy="12" r="7"/><polyline points="9 12 12 9 15 12"/></svg>`;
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

    function speakText(text) {
        if (!state.voiceEnabled || !text || typeof window === 'undefined') return;
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (tts) {
            tts.speak({ text }).catch(() => {});
        } else if (window.speechSynthesis) {
            try {
                window.speechSynthesis.cancel();
                const utt = new SpeechSynthesisUtterance(text);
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

    async function selectVoice() {
        const tts = window.Capacitor?.Plugins?.XMapsTts;
        if (!tts) return;
        const installed = await tts.getVoices().catch(() => ({ voices: [] }));
        const voices = installed.voices || [];
        const preferred = voices.find(v => v.id === voicePrefs.voiceId) || voices.find(v => v.networkRequired === false);
        const voiceId = preferred ? preferred.id : '';
        if (voicePrefs.voiceId !== voiceId) {
            voicePrefs.voiceId = voiceId;
            persistVoicePrefs();
            await tts.setVoice({ voiceId }).catch(() => {});
        }
    }

    function maybeVoice(payload, sample, advanced, summary) {
        if (!state.voiceEnabled) {
            voice.reset();
            return;
        }
        const now = Date.now();
        const route = state.activeRoute;
        const steps = route.steps || [];
        const off = advanced.offRoute && sample.reliable;
        const phrase = voice.select({
            final: summary.distToManeuver <= 12 && summary.maneuverIdx < steps.length
                ? { key: `final:${summary.maneuverIdx}`, phrase: steps[summary.maneuverIdx].instruction }
                : null,
            instruction: summary.distToManeuver > 12 && summary.distToManeuver <= voice.reminderDistance(summary.distToManeuver, payload.speed, state.navMode)
                ? { key: `near:${summary.maneuverIdx}`, phrase: `In ${formatDistance(summary.distToManeuver)}, ${steps[summary.maneuverIdx]?.instruction || ''}` }
                : null,
            off: off && (!state.nav.offAnnounced || now - state.nav.offAnnounced > 20000)
                ? { key: `off:${Math.floor(now / 20000)}`, phrase: 'You have left the route' }
                : null
        }, now);
        if (off) state.nav.offAnnounced = now;
        if (phrase) speakText(phrase);
    }

    function deviationThreshold(sample) {
        return Math.min(75, Math.max(30, sample.positionError * 1.6));
    }

    function sameDest(a, b) {
        return Boolean(a && b && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6);
    }

    async function requestReroute(origin) {
        const nav = state.nav;
        const dest = state.selectedDest;
        if (!nav || !dest || nav.arrived || state.uiMode !== 'nav') return;
        const session = nav;
        const version = nav.routeVersion;
        const reqId = (nav.rerouteSeq = (nav.rerouteSeq || 0) + 1);
        const mode = state.navMode === 'walking' ? 'walking' : 'driving';
        nav.rerouting = true;
        nav.rerouteTried = true;
        setRerouting(true);
        let result = null;
        try {
            result = await router.route(
                origin.lat, origin.lon, dest.lat, dest.lon,
                state.activeLocalMap,
                { mode, isOnline: state.online, forceOffline: false }
            );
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
        drawRoutePolylines();
        speakText('Rerouting complete. Continue on the new route');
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
            mode: state.navMode,
            routes: state.routes.map(({ _index, ...rest }) => rest),
            selectedRouteIdx: state.selectedRouteIdx,
            activeRoute: activeIdx >= 0 ? activeIdx : 0,
            appearance: nav.appearance,
            corridor: nav.corridor
        };
    }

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
        state.navMode = saved.mode || 'driving';
        state.routes = validRoutes;
        state.selectedRouteIdx = activeIdx;
        state.activeRoute = validRoutes[activeIdx];

        const restoredApp = RouteProgress.validAppearance(saved.appearance, state.activeRoute.coordinates.length)
            ? saved.appearance
            : null;
        state.nav = newNavigation(state.activeRoute, restoredApp);
        state.nav.stalePosition = true;
        state.nav.corridor = saved.corridor || null;
        voice.reset();
        if (destMarker && map) map.removeLayer(destMarker);
        if (map) destMarker = L.marker([saved.destination.lat, saved.destination.lon]).addTo(map);
        setUiMode('nav');
        drawRoutePolylines();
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
        const regions = await mapStore.listRegions();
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
            return;
        }

        const seen = new Set();
        results.filter(r => {
            const k = `${r.name}:${r.lat.toFixed(4)}:${r.lon.toFixed(4)}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        }).slice(0, 20).forEach(r => appendSearchResultRow(list, r));
    }

    function appendSearchResultRow(container, item) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-result-item';
        btn.innerHTML = `
            <div class="result-main">
                <div class="result-title"></div>
                <div class="result-sub"></div>
            </div>
            <span class="result-badge"></span>
        `;
        btn.querySelector('.result-title').textContent = item.name;
        btn.querySelector('.result-sub').textContent = item.address || `${item.lat.toFixed(4)}, ${item.lon.toFixed(4)}`;
        btn.querySelector('.result-badge').textContent = item.badge || 'Place';
        btn.addEventListener('click', () => {
            mapStore.addRecentSearch(item);
            $('search-modal').classList.add('hidden');
            if (state.pickTarget === 'origin') {
                state.selectedOrigin = item;
                openRouteSelection(true);
            } else if (state.uiMode === 'route') {
                state.selectedDest = item;
                if (destMarker) map.removeLayer(destMarker);
                destMarker = L.marker([item.lat, item.lon]).addTo(map);
                openRouteSelection(true);
            } else {
                setDestination(item.lat, item.lon, item.name, item.address || 'Selected place');
            }
        });
        container.appendChild(btn);
    }

    function renderDefaultSearchLists() {
        const list = $('search-results-list');
        list.innerHTML = '';
        const recents = mapStore.getRecentSearches();
        const saved = mapStore.getSavedPlaces();
        const combined = [
            ...saved.slice(0, 5).map(p => ({ ...p, badge: 'Saved' })),
            ...recents.map(r => ({ ...r, badge: 'Recent' }))
        ];
        if (!combined.length) {
            list.innerHTML = '<div class="empty-state">Search any address, road, coordinate, or downloaded place.</div>';
            return;
        }
        combined.forEach(item => appendSearchResultRow(list, item));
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
        $('offline-tile-usage').textContent = `${formatBytes(usage.tileBytes)} / 50 MB (${usage.tileCount} tiles)`;
        const pct = Math.min(100, Math.round((usage.tileBytes / mapStore.tileLimitBytes) * 100));
        $('offline-tile-bar').style.width = `${pct}%`;

        $('offline-est-size').textContent = `~${formatBytes(mapStore.estimateRegionSizeBytes(state.selectedRadius))}`;
        $('offline-net-warning').classList.toggle('hidden', state.online);

        const regions = await mapStore.listRegions();
        const container = $('offline-regions-list');
        container.innerHTML = '';
        if (!regions.length) {
            container.innerHTML = '<div class="empty-state">No offline regions downloaded yet.</div>';
            return;
        }
        regions.forEach(reg => {
            const card = document.createElement('div');
            card.className = 'region-card';
            const dateStr = reg.downloadedAt ? new Date(reg.downloadedAt).toLocaleDateString() : '';
            card.innerHTML = `
                <div class="region-head">
                    <span class="region-name"></span>
                    <span class="result-badge">${formatBytes(reg.sizeBytes || 0)}</span>
                </div>
                <div class="region-meta">${reg.roadCount || 0} roads · ${reg.poiCount || 0} POIs · ${(reg.radiusMeters / 1000).toFixed(0)} km · ${dateStr}</div>
                <div class="region-actions">
                    <button class="btn-primary-sm" data-act="load" type="button">Use on Map</button>
                    <button class="btn-outline-sm" data-act="update" type="button">Update</button>
                    <button class="btn-outline-sm" data-act="delete" type="button">Delete</button>
                </div>
            `;
            card.querySelector('.region-name').textContent = reg.name;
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
            card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
                await mapStore.deleteRegion(reg.id);
                refreshOfflineModal();
                showToast('Offline region deleted');
            });
            container.appendChild(card);
        });
    }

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
        $('btn-download-region').disabled = true;

        try {
            const record = await mapStore.downloadRegion({
                id,
                name: name || `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
                lat,
                lon,
                radiusMeters,
                signal: state.dlAbortController.signal,
                onProgress: (pct, msg) => {
                    bar.style.width = `${pct}%`;
                    status.textContent = msg;
                }
            });
            activateLocalRegion(record, false);
            showToast(`Saved ${record.name}`);
            await refreshOfflineModal();
        } catch (err) {
            if (err.name === 'AbortError') showToast('Download cancelled');
            else showToast(err.message || 'Download failed');
        } finally {
            state.dlAbortController = null;
            progWrap.classList.add('hidden');
            $('btn-download-region').disabled = false;
        }
    }

    function renderSavedModal() {
        const list = $('saved-places-list');
        const places = mapStore.getSavedPlaces();
        list.innerHTML = '';
        if (!places.length) {
            list.innerHTML = '<div class="empty-state">Tap Save on any destination to bookmark it for offline access.</div>';
            return;
        }
        places.forEach(p => appendSearchResultRow(list, { ...p, badge: 'Saved' }));
    }

    function bindEvents() {
        $('btn-open-search').addEventListener('click', () => {
            state.pickTarget = 'destination';
            $('btn-use-my-location').classList.add('hidden');
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
            setTimeout(() => $('search-input').focus(), 50);
        });

        $('btn-close-search').addEventListener('click', () => $('search-modal').classList.add('hidden'));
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
            if (state.lastFix) {
                map.setView([state.lastFix.lat, state.lastFix.lon], Math.max(map.getZoom(), 16));
            } else {
                showToast('Waiting for GNSS location');
                checkPermissionsAndCapabilities();
            }
        });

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
        $('btn-dest-save').addEventListener('click', () => {
            if (!state.selectedDest) return;
            const saved = mapStore.toggleSavedPlace(state.selectedDest);
            updateSavedPlaceButton();
            showToast(saved ? 'Saved to places' : 'Removed from saved places');
        });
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
            $('btn-use-my-location').classList.add('hidden');
            $('search-modal').classList.remove('hidden');
            renderDefaultSearchLists();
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
                computeRoutes();
            });
        });

        $('btn-start-navigation').addEventListener('click', startTurnByTurnNavigation);
        $('btn-exit-navigation').addEventListener('click', exitTurnByTurnNavigation);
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
                if (t === 'saved') {
                    renderSavedModal();
                    $('saved-modal').classList.remove('hidden');
                } else if (t === 'offline') {
                    $('offline-modal').classList.remove('hidden');
                    refreshOfflineModal();
                } else {
                    $('saved-modal').classList.add('hidden');
                    $('offline-modal').classList.add('hidden');
                }
            });
        });

        $('btn-offline-shortcut').addEventListener('click', () => {
            $('offline-modal').classList.remove('hidden');
            refreshOfflineModal();
        });
        $('btn-close-offline').addEventListener('click', () => $('offline-modal').classList.add('hidden'));
        $('btn-close-saved').addEventListener('click', () => $('saved-modal').classList.add('hidden'));

        document.querySelectorAll('.radius-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                state.selectedRadius = parseInt(chip.dataset.radius, 10) || 2000;
                document.querySelectorAll('.radius-chip').forEach(c => c.classList.toggle('active', c === chip));
                $('offline-est-size').textContent = `~${formatBytes(mapStore.estimateRegionSizeBytes(state.selectedRadius))}`;
            });
        });

        $('btn-download-region').addEventListener('click', () => {
            const c = map.getCenter();
            const customName = $('offline-region-name').value.trim();
            startRegionDownload(c.lat, c.lng, customName, state.selectedRadius);
        });
        $('btn-cancel-download').addEventListener('click', () => {
            if (state.dlAbortController) state.dlAbortController.abort();
        });
        $('btn-clear-tile-cache').addEventListener('click', async () => {
            await mapStore.clearTileCache();
            await refreshOfflineModal();
            showToast('Temporary tile cache cleared');
        });

        $('btn-open-settings').addEventListener('click', () => $('settings-modal').classList.remove('hidden'));
        $('btn-close-settings').addEventListener('click', () => $('settings-modal').classList.add('hidden'));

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
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                if (state.uiMode === 'nav') persistNavigation();
            } else {
                checkPermissionsAndCapabilities();
                if (state.lastEstimate) handleEngineUpdate(state.lastEstimate);
            }
        });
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

        await checkPermissionsAndCapabilities();
        await engine.initModel();
        if (window.Capacitor?.Plugins?.XMapsTts && state.voiceEnabled) await selectVoice();

        const regions = await mapStore.listRegions();
        if (regions.length && regions[0].data) {
            activateLocalRegion(regions[0], false);
        }

        const previous = await mapStore.getNavigation('last_navigation');
        const restored = await restoreNavigation(previous);
        if (!restored) {
            await releaseNavigation(previous);
            const savedRoute = await mapStore.getActiveRoute();
            if (savedRoute && savedRoute.destination && savedRoute.route) {
                state.selectedDest = savedRoute.destination;
                state.selectedOrigin = savedRoute.origin || null;
                state.navMode = savedRoute.mode || 'driving';
                state.routes = Array.isArray(savedRoute.routes) && savedRoute.routes.length
                    ? savedRoute.routes
                    : [savedRoute.route];
                state.selectedRouteIdx = Number.isInteger(savedRoute.selectedRouteIdx) &&
                    savedRoute.selectedRouteIdx >= 0 &&
                    savedRoute.selectedRouteIdx < state.routes.length
                    ? savedRoute.selectedRouteIdx
                    : 0;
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
