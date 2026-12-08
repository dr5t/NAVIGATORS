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
        storageStats: null
    };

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
        const el = $('toast');
        el.textContent = msg;
        el.classList.remove('hidden');
        clearTimeout(showToast._timer);
        showToast._timer = setTimeout(() => el.classList.add('hidden'), ms);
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

    function updateUserPuck(lat, lon, headingRad, gnssState) {
        if (!map || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const deg = Number.isFinite(headingRad) ? (headingRad * 180 / Math.PI) : 0;
        const isDr = gnssState === 'DEAD_RECKONING' || gnssState === 'GNSS_DEGRADED' || gnssState === 'REACQUIRING';
        const html = `<div class="user-puck-wrap"><div class="user-puck-dot ${isDr ? 'dr' : ''}" style="transform:rotate(${deg.toFixed(1)}deg)"><div class="user-puck-heading"></div></div></div>`;

        if (!userMarker) {
            const icon = L.divIcon({ className: '', html, iconSize: [26, 26], iconAnchor: [13, 13] });
            userMarker = L.marker([lat, lon], { icon, zIndexOffset: 900 }).addTo(map);
            map.setView([lat, lon], Math.max(map.getZoom(), 16));
        } else {
            userMarker.setLatLng([lat, lon]);
            const el = userMarker.getElement();
            if (el) {
                const dot = el.querySelector('.user-puck-dot');
                if (dot) {
                    dot.classList.toggle('dr', isDr);
                    dot.style.transform = `rotate(${deg.toFixed(1)}deg)`;
                }
            }
        }

        if (state.uiMode === 'nav' && state.navFollowCamera) {
            map.panTo([lat, lon], { animate: true, duration: 0.35 });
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

    function handleEngineUpdate(payload) {
        if (!payload) return;
        state.lastEstimate = payload;
        const gState = payload.gnss_state || 'STANDBY';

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

        if (Number.isFinite(payload.estimated_lat) && Number.isFinite(payload.estimated_lon)) {
            state.lastFix = { lat: payload.estimated_lat, lon: payload.estimated_lon };
            updateUserPuck(payload.estimated_lat, payload.estimated_lon, payload.heading, gState);
            if (!state.activeLocalMap) {
                loadMatchingOfflineRegion(payload.estimated_lat, payload.estimated_lon);
            }
            if (state.uiMode === 'nav' && state.activeRoute) {
                updateActiveNavigationProgress(payload);
            }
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
                route: state.routes[0],
                corridorRoads: state.activeLocalMap?.data?.roads?.slice(0, 200) || []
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

    function speakText(text) {
        if (!state.voiceEnabled || typeof window === 'undefined' || !window.speechSynthesis) return;
        try {
            window.speechSynthesis.cancel();
            const utt = new SpeechSynthesisUtterance(text);
            utt.rate = 1.02;
            window.speechSynthesis.speak(utt);
        } catch (e) {
        }
    }

    function updateVoiceIcons() {
        $('icon-voice-on').classList.toggle('hidden', !state.voiceEnabled);
        $('icon-voice-off').classList.toggle('hidden', state.voiceEnabled);
    }

    async function startTurnByTurnNavigation() {
        const chosen = state.routes[state.selectedRouteIdx];
        if (!chosen) return;
        state.activeRoute = chosen;
        state.currentStepIdx = 0;
        state.lastSpokenStep = -1;
        state.navFollowCamera = true;
        setUiMode('nav');

        const engineMode = state.navMode === 'walking' ? 'walking' : 'vehicle';
        if (engine) {
            await engine.start(engineMode, state.stepLength);
        }
        renderActiveStep(chosen.steps?.[0], chosen.steps?.[1], chosen.distance_m, chosen.duration_s, 0);
        if (chosen.steps?.[0]) {
            speakText(chosen.steps[0].instruction);
            state.lastSpokenStep = 0;
        }
        if (state.lastFix) {
            map.setView([state.lastFix.lat, state.lastFix.lon], 17);
        }
    }

    async function exitTurnByTurnNavigation() {
        state.activeRoute = null;
        state.navFollowCamera = true;
        if (typeof window !== 'undefined' && window.speechSynthesis) {
            window.speechSynthesis.cancel();
        }
        await mapStore.clearActiveRoute();
        setUiMode('explore');
        if (engine && engine.navigationMode !== 'vehicle') {
            await engine.start('vehicle', state.stepLength);
        }
    }

    function renderActiveStep(step, nextStep, remDist, remDur, speedMps) {
        $('nav-step-distance').textContent = step ? formatDistance(step.distance_m) : formatDistance(remDist);
        $('nav-step-instruction').textContent = step ? step.instruction : 'Continue along route';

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
        $('nav-rem-dist').textContent = formatDistance(remDist);
        const kmh = Math.round((speedMps || 0) * 3.6);
        $('nav-live-speed').textContent = state.units === 'imperial' ? `${Math.round(kmh * 0.621371)} mph` : `${kmh} km/h`;

        const gState = state.lastEstimate?.gnss_state || 'STANDBY';
        $('nav-mode-badge').textContent = gState === 'DEAD_RECKONING' ? 'DR + AI' : (gState === 'REACQUIRING' ? 'REACQ' : 'GPS');
    }

    function updateActiveNavigationProgress(payload) {
        const route = state.activeRoute;
        if (!route || !Array.isArray(route.steps)) return;

        const steps = route.steps;
        let idx = state.currentStepIdx;
        while (idx < steps.length - 1 && steps[idx].location) {
            const distToStep = haversineMeters(payload.estimated_lat, payload.estimated_lon, steps[idx].location[0], steps[idx].location[1]);
            if (distToStep < 22) {
                idx++;
                state.currentStepIdx = idx;
                if (state.lastSpokenStep !== idx && steps[idx]) {
                    speakText(steps[idx].instruction);
                    state.lastSpokenStep = idx;
                }
            } else {
                break;
            }
        }

        let minToRoute = Infinity;
        for (const pt of route.coordinates || []) {
            const d = haversineMeters(payload.estimated_lat, payload.estimated_lon, pt[0], pt[1]);
            if (d < minToRoute) minToRoute = d;
        }

        const dest = state.selectedDest;
        const remDist = dest ? haversineMeters(payload.estimated_lat, payload.estimated_lon, dest.lat, dest.lon) : route.distance_m;
        const avgSpeed = Math.max(payload.speed || 0, state.navMode === 'walking' ? 1.4 : 8.5);
        const remDur = remDist / avgSpeed;

        renderActiveStep(steps[idx], steps[idx + 1], remDist, remDur, payload.speed || 0);

        if (dest && remDist < 20) {
            speakText('You have arrived at your destination');
            showToast('Arrived at destination');
            exitTurnByTurnNavigation();
            return;
        }

        if (minToRoute > 70 && !updateActiveNavigationProgress._rerouting && (state.online || state.activeLocalMap)) {
            updateActiveNavigationProgress._rerouting = true;
            router.route(
                payload.estimated_lat, payload.estimated_lon, dest.lat, dest.lon,
                state.activeLocalMap, { mode: state.navMode, isOnline: state.online, forceOffline: !state.online }
            ).then(newRoute => {
                state.activeRoute = newRoute;
                state.routes = [newRoute];
                state.selectedRouteIdx = 0;
                state.currentStepIdx = 0;
                drawRoutePolylines();
                showToast('Route updated');
            }).catch(() => {}).finally(() => {
                updateActiveNavigationProgress._rerouting = false;
            });
        }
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
        $('btn-nav-voice').addEventListener('click', () => {
            state.voiceEnabled = !state.voiceEnabled;
            $('setting-voice').checked = state.voiceEnabled;
            saveSettings();
            updateVoiceIcons();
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
        $('setting-voice').addEventListener('change', (e) => {
            state.voiceEnabled = e.target.checked;
            saveSettings();
            updateVoiceIcons();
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
            if (!document.hidden) checkPermissionsAndCapabilities();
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
        }

        await checkPermissionsAndCapabilities();
        await engine.initModel();

        const regions = await mapStore.listRegions();
        if (regions.length && regions[0].data) {
            activateLocalRegion(regions[0], false);
        }

        const savedRoute = await mapStore.getActiveRoute();
        if (savedRoute && savedRoute.destination && savedRoute.route) {
            state.selectedDest = savedRoute.destination;
            state.selectedOrigin = savedRoute.origin || null;
            state.navMode = savedRoute.mode || 'driving';
            state.routes = [savedRoute.route];
            state.selectedRouteIdx = 0;
        }

        await engine.start('vehicle', state.stepLength);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }
})();
