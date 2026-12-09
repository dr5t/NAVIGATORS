function geoMeters(a, b) {
    const R = 6371000;
    const dLat = (b[0] - a[0]) * Math.PI / 180;
    const dLon = (b[1] - a[1]) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

class NavigatorsRouter {
    constructor() {
        this.baseUrl = 'https://router.project-osrm.org/route/v1';
    }

    static normalizePreferences(options = {}) {
        const src = options?.routePrefs || options?.preferences || options || {};
        return {
            preference: src.preference === 'shortest' ? 'shortest' : 'fastest',
            avoidTolls: Boolean(src.avoidTolls),
            avoidHighways: Boolean(src.avoidHighways),
            avoidFerries: Boolean(src.avoidFerries),
            avoidMode: src.avoidMode === 'penalty' ? 'penalty' : 'strict'
        };
    }

    static summarizeViaRoads(steps) {
        const roadTotals = new Map();
        for (const s of steps || []) {
            const name = typeof s?.roadName === 'string' ? s.roadName.trim() : '';
            if (!name || name.toLowerCase() === 'road') continue;
            const d = Number.isFinite(s.distance_m) ? s.distance_m : 0;
            roadTotals.set(name, (roadTotals.get(name) || 0) + d);
        }
        const ranked = Array.from(roadTotals.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 2)
            .map(([name]) => name);
        return ranked.length ? `Via ${ranked.join(' & ')}` : '';
    }

    static deduplicateRoutes(routes) {
        const out = [];
        for (const r of routes || []) {
            if (!r || !Array.isArray(r.coordinates) || r.coordinates.length < 2) continue;
            const duplicate = out.some(existing =>
                existing.routeId === r.routeId ||
                (Math.abs((existing.distance_m || 0) - (r.distance_m || 0)) < 25 &&
                 Math.abs((existing.duration_s || 0) - (r.duration_s || 0)) < 5 &&
                 existing.viaSummary === r.viaSummary)
            );
            if (!duplicate) out.push(r);
        }
        return out;
    }

    async route(startLat, startLon, endLat, endLon, localMap = null, options = {}) {
        const mode = options.mode === 'walking' ? 'walking' : 'driving';
        const prefs = NavigatorsRouter.normalizePreferences(options);
        const forceOffline = Boolean(options.forceOffline);
        const isOnline = options.isOnline !== undefined ? Boolean(options.isOnline) : (typeof navigator !== 'undefined' ? navigator.onLine : false);

        if (!Number.isFinite(startLat) || !Number.isFinite(startLon) ||
            !Number.isFinite(endLat) || !Number.isFinite(endLon)) {
            return { success: false, error: 'Invalid start or destination coordinates.' };
        }

        let onlineError = null;
        if (!forceOffline && isOnline) {
            try {
                const onlineResult = await this.routeOnline(startLat, startLon, endLat, endLon, mode, prefs);
                if (onlineResult.success) {
                    return onlineResult;
                }
                onlineError = onlineResult.error;
            } catch (err) {
            }
        }

        if (localMap && localMap.data && Array.isArray(localMap.data.roads) && localMap.data.roads.length > 0) {
            return this.routeOffline(startLat, startLon, endLat, endLon, localMap, mode, prefs);
        }

        return {
            success: false,
            error: onlineError || (isOnline
                ? 'Routing service unavailable and no offline map covers this area.'
                : 'Offline mode active and no downloaded road map covers this area.')
        };
    }

    static optimizeStopOrder(origin, stops, finalDest) {
        const clean = (Array.isArray(stops) ? stops : []).filter(
            s => s && Number.isFinite(s.lat) && Number.isFinite(s.lon)
        );
        if (!origin || !Number.isFinite(origin.lat) || !Number.isFinite(origin.lon) || clean.length < 2) {
            return [...clean];
        }
        const remaining = [...clean];
        const ordered = [];
        let cursor = origin;
        while (remaining.length) {
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < remaining.length; i++) {
                const d = geoMeters([cursor.lat, cursor.lon], [remaining[i].lat, remaining[i].lon]);
                if (d < bestDist) {
                    bestDist = d;
                    bestIdx = i;
                }
            }
            cursor = remaining.splice(bestIdx, 1)[0];
            ordered.push(cursor);
        }
        const pathCost = (seq) => {
            let sum = geoMeters([origin.lat, origin.lon], [seq[0].lat, seq[0].lon]);
            for (let i = 1; i < seq.length; i++) {
                sum += geoMeters([seq[i - 1].lat, seq[i - 1].lon], [seq[i].lat, seq[i].lon]);
            }
            if (finalDest) sum += geoMeters([seq[seq.length - 1].lat, seq[seq.length - 1].lon], [finalDest.lat, finalDest.lon]);
            return sum;
        };
        let improved = true;
        let currentCost = pathCost(ordered);
        while (improved) {
            improved = false;
            for (let i = 0; i < ordered.length - 1; i++) {
                for (let j = i + 1; j < ordered.length; j++) {
                    const candidate = [...ordered.slice(0, i), ...ordered.slice(i, j + 1).reverse(), ...ordered.slice(j + 1)];
                    const candCost = pathCost(candidate);
                    if (candCost + 0.5 < currentCost) {
                        ordered.splice(0, ordered.length, ...candidate);
                        currentCost = candCost;
                        improved = true;
                    }
                }
            }
        }
        return ordered;
    }

    async routeMultiStop(waypoints, localMap = null, options = {}) {
        const filtered = (Array.isArray(waypoints) ? waypoints : []).filter(
            w => w && Number.isFinite(w.lat) && Number.isFinite(w.lon)
        );
        const list = [];
        for (let i = 0; i < filtered.length; i++) {
            const pt = filtered[i];
            const prev = list[list.length - 1];
            const isLast = i === filtered.length - 1;
            if (!prev || geoMeters([prev.lat, prev.lon], [pt.lat, pt.lon]) >= 1) {
                list.push(pt);
            } else if (isLast && list.length > 1) {
                list[list.length - 1] = pt;
            }
        }
        if (list.length < 2) {
            return { success: false, error: 'Choose at least an origin and destination.' };
        }
        if (list.length === 2) {
            return this.route(list[0].lat, list[0].lon, list[1].lat, list[1].lon, localMap, options);
        }

        const mode = options.mode === 'walking' ? 'walking' : 'driving';
        const prefs = NavigatorsRouter.normalizePreferences(options);
        const forceOffline = Boolean(options.forceOffline);
        const isOnline = options.isOnline !== undefined ? Boolean(options.isOnline) : (typeof navigator !== 'undefined' ? navigator.onLine : false);

        let onlineError = null;
        if (!forceOffline && isOnline) {
            try {
                const onlineResult = await this.routeOnlineMultiStop(list, mode, prefs);
                if (onlineResult.success) return onlineResult;
                onlineError = onlineResult.error;
            } catch (e) {
            }
        }

        if (localMap && localMap.data && Array.isArray(localMap.data.roads) && localMap.data.roads.length > 0) {
            return this.routeOfflineMultiStop(list, localMap, mode, prefs);
        }

        return {
            success: false,
            error: onlineError || (isOnline
                ? 'Routing service unavailable and no offline map covers all stops.'
                : 'Offline mode active and no downloaded map covers all stops.')
        };
    }

    static optimizeStopOrder(origin, stops, finalDest) {
        const clean = (Array.isArray(stops) ? stops : []).filter(
            s => s && Number.isFinite(s.lat) && Number.isFinite(s.lon)
        );
        if (!origin || !Number.isFinite(origin.lat) || !Number.isFinite(origin.lon) || clean.length < 2) {
            return [...clean];
        }
        const remaining = [...clean];
        const ordered = [];
        let cursor = origin;
        while (remaining.length) {
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < remaining.length; i++) {
                const d = geoMeters([cursor.lat, cursor.lon], [remaining[i].lat, remaining[i].lon]);
                if (d < bestDist) {
                    bestDist = d;
                    bestIdx = i;
                }
            }
            cursor = remaining.splice(bestIdx, 1)[0];
            ordered.push(cursor);
        }
        const pathCost = (seq) => {
            let sum = geoMeters([origin.lat, origin.lon], [seq[0].lat, seq[0].lon]);
            for (let i = 1; i < seq.length; i++) {
                sum += geoMeters([seq[i - 1].lat, seq[i - 1].lon], [seq[i].lat, seq[i].lon]);
            }
            if (finalDest) sum += geoMeters([seq[seq.length - 1].lat, seq[seq.length - 1].lon], [finalDest.lat, finalDest.lon]);
            return sum;
        };
        let improved = true;
        let currentCost = pathCost(ordered);
        while (improved) {
            improved = false;
            for (let i = 0; i < ordered.length - 1; i++) {
                for (let j = i + 1; j < ordered.length; j++) {
                    const candidate = [...ordered.slice(0, i), ...ordered.slice(i, j + 1).reverse(), ...ordered.slice(j + 1)];
                    const candCost = pathCost(candidate);
                    if (candCost + 0.5 < currentCost) {
                        ordered.splice(0, ordered.length, ...candidate);
                        currentCost = candCost;
                        improved = true;
                    }
                }
            }
        }
        return ordered;
    }

    async routeMultiStop(waypoints, localMap = null, options = {}) {
        const filtered = (Array.isArray(waypoints) ? waypoints : []).filter(
            w => w && Number.isFinite(w.lat) && Number.isFinite(w.lon)
        );
        const list = [];
        for (let i = 0; i < filtered.length; i++) {
            const pt = filtered[i];
            const prev = list[list.length - 1];
            const isLast = i === filtered.length - 1;
            if (!prev || geoMeters([prev.lat, prev.lon], [pt.lat, pt.lon]) >= 1) {
                list.push(pt);
            } else if (isLast && list.length > 1) {
                list[list.length - 1] = pt;
            }
        }
        if (list.length < 2) {
            return { success: false, error: 'Choose at least an origin and destination.' };
        }
        if (list.length === 2) {
            return this.route(list[0].lat, list[0].lon, list[1].lat, list[1].lon, localMap, options);
        }

        const mode = options.mode === 'walking' ? 'walking' : 'driving';
        const forceOffline = Boolean(options.forceOffline);
        const isOnline = options.isOnline !== undefined ? Boolean(options.isOnline) : (typeof navigator !== 'undefined' ? navigator.onLine : false);

        if (!forceOffline && isOnline) {
            try {
                const onlineResult = await this.routeOnlineMultiStop(list, mode);
                if (onlineResult.success) return onlineResult;
            } catch (e) {
            }
        }

        if (localMap && localMap.data && Array.isArray(localMap.data.roads) && localMap.data.roads.length > 0) {
            return this.routeOfflineMultiStop(list, localMap, mode);
        }

        return {
            success: false,
            error: isOnline
                ? 'Routing service unavailable and no offline map covers all stops.'
                : 'Offline mode active and no downloaded map covers all stops.'
        };
    }

    static hashRoute(coords, source, mode) {
        let h1 = 0x811c9dc5;
        let h2 = 0x9e3779b9;
        const mix = (str) => {
            for (let i = 0; i < str.length; i++) {
                const c = str.charCodeAt(i);
                h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
                h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
            }
        };
        mix(`${source}|${mode}|${coords?.length || 0}`);
        for (const pt of coords || []) {
            mix(`${pt[0].toFixed(5)},${pt[1].toFixed(5)};`);
        }
        return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
    }

    static distanceMeters(coords) {
        let total = 0;
        for (let i = 1; i < (coords ? coords.length : 0); i++) {
            total += geoMeters(coords[i - 1], coords[i]);
        }
        return total;
    }

    static isValid(route, origin, dest) {
        if (!route || typeof route !== 'object') return false;
        const coords = route.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return false;
        if (!coords.every(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))) return false;
        if (!Number.isFinite(route.distance_m) || route.distance_m <= 0) return false;
        const length = NavigatorsRouter.distanceMeters(coords);
        if (length <= 0 || route.distance_m < length * 0.5 || route.distance_m > length * 1.5) return false;
        if (origin && geoMeters(coords[0], [origin.lat, origin.lon]) > 250) return false;
        if (dest && geoMeters(coords[coords.length - 1], [dest.lat, dest.lon]) > 250) return false;
        return Array.isArray(route.steps) && route.steps.length > 0;
    }

    _parseOsrmStep(step) {
        const mType = step.maneuver?.type || 'turn';
        const mMod = step.maneuver?.modifier || '';
        const rName = step.name || 'road';
        const exitNum = Number.isInteger(step.maneuver?.exit) && step.maneuver.exit > 0 ? step.maneuver.exit : null;
        const exitRef = typeof step.exits === 'string' && step.exits.trim()
            ? step.exits.trim()
            : (typeof step.destinations === 'string' && step.destinations.trim() ? step.destinations.trim() : null);
        const ixWithLanes = Array.isArray(step.intersections)
            ? step.intersections.find(ix => Array.isArray(ix?.lanes) && ix.lanes.length > 0)
            : null;
        const lanes = ixWithLanes
            ? ixWithLanes.lanes
                .filter(l => Array.isArray(l?.indications) && l.indications.length > 0)
                .map(l => ({
                    valid: Boolean(l.valid),
                    indications: l.indications.map(ind => String(ind).toLowerCase())
                }))
            : null;
        const maneuverLoc = Array.isArray(step.maneuver?.location)
            ? [step.maneuver.location[1], step.maneuver.location[0]]
            : (Array.isArray(step.geometry?.coordinates) && step.geometry.coordinates.length
                ? [step.geometry.coordinates[0][1], step.geometry.coordinates[0][0]]
                : null);
        let instruction = step.maneuver?.instruction;
        if (!instruction) {
            if (mType === 'depart') instruction = 'Head on ' + rName;
            else if (mType === 'arrive') instruction = 'Arrive at destination';
            else if (mType === 'roundabout' || mType === 'rotary' || mType === 'exit roundabout') {
                instruction = exitNum
                    ? `Take exit ${exitNum} from roundabout onto ${rName}`
                    : `Enter roundabout toward ${rName}`;
            } else if (mType === 'off ramp') {
                instruction = exitRef ? `Take exit ${exitRef} onto ${rName}` : `Take exit onto ${rName}`;
            } else if (mType === 'fork') {
                instruction = `Keep ${mMod || 'right'} onto ${rName}`.replace(/\s+/g, ' ').trim();
            } else if (mType === 'merge') {
                instruction = `Merge ${mMod || ''} onto ${rName}`.replace(/\s+/g, ' ').trim();
            } else if (mMod.includes('uturn')) {
                instruction = `Make a U-turn onto ${rName}`;
            } else instruction = `${mType.replace('_', ' ')} ${mMod} onto ${rName}`.replace(/\s+/g, ' ').trim();
        }
        return {
            instruction,
            type: mType,
            modifier: mMod,
            roadName: rName,
            exit: exitNum,
            exitRef,
            lanes: lanes && lanes.length ? lanes : null,
            distance_m: step.distance,
            duration_s: step.duration,
            location: maneuverLoc
        };
    }

    _buildOsrmExcludeClasses(prefs, mode) {
        if (mode !== 'driving') return [];
        const classes = [];
        if (prefs.avoidTolls) classes.push('toll');
        if (prefs.avoidHighways) classes.push('motorway');
        if (prefs.avoidFerries) classes.push('ferry');
        return classes;
    }

    async _fetchOsrmWithPreference(baseQueryUrl, prefs, mode, signal) {
        const warnings = [];
        const excludeClasses = this._buildOsrmExcludeClasses(prefs, mode);
        let excludeApplied = excludeClasses.length > 0;
        const primaryUrl = excludeClasses.length
            ? `${baseQueryUrl}&exclude=${excludeClasses.join(',')}`
            : baseQueryUrl;

        let resp = await fetch(primaryUrl, { signal });
        let data = null;
        if (resp.ok) {
            data = await resp.json();
        }
        const unsupportedExclude = excludeClasses.length > 0 && (
            resp.status === 400 ||
            (data && (data.code === 'InvalidOptions' || data.code === 'InvalidValue'))
        );
        if (unsupportedExclude) {
            if (prefs.avoidMode === 'strict') {
                throw new Error('Online provider cannot enforce strict avoidance. Try a downloaded map or choose Prefer Avoid.');
            }
            excludeApplied = false;
            warnings.push('Online routing provider does not enforce requested road avoidance here; preferences cannot be guaranteed.');
            resp = await fetch(baseQueryUrl, { signal });
            data = resp.ok ? await resp.json() : null;
        }
        return { resp, data, excludeApplied, excludeRequested: excludeClasses.length > 0, warnings };
    }

    _applyOnlinePreferencePostProcess(routes, prefs, mode, fetchMeta) {
        const warnings = [...fetchMeta.warnings];
        const distinct = NavigatorsRouter.deduplicateRoutes(routes).filter(r => !(prefs.avoidMode === 'strict' && prefs.avoidFerries && r.usesFerry));
        if (!distinct.length) return { routes: [], warnings };

        if (prefs.avoidFerries && distinct.some(r => r.usesFerry)) {
            if (!warnings.some(w => w.includes('ferr'))) {
                warnings.push('Provider returned a ferry segment despite avoid ferries setting.');
            }
        }
        if (mode === 'walking' && prefs.avoidTolls) {
            warnings.push('Toll avoidance applies primarily to vehicle routes.');
        }

        if (prefs.preference === 'shortest') {
            distinct.sort((a, b) => (a.distance_m - b.distance_m) || (a.duration_s - b.duration_s));
            if (distinct.length < 2) {
                warnings.push('Provider returned 1 fastest route; distinct shortest alternative unavailable online.');
            }
        } else {
            distinct.sort((a, b) => (a.duration_s - b.duration_s) || (a.distance_m - b.distance_m));
        }

        distinct.forEach((r, idx) => {
            r.preference = prefs.preference;
            r.excludeApplied = fetchMeta.excludeApplied;
            r.isShortest = prefs.preference === 'shortest' && idx === 0;
            r.isFastest = prefs.preference === 'fastest' && idx === 0;
        });
        return { routes: distinct, warnings };
    }

    async routeOnline(startLat, startLon, endLat, endLon, mode = 'driving', prefsArg = null) {
        const prefs = NavigatorsRouter.normalizePreferences(prefsArg);
        const profile = mode === 'walking' ? 'foot' : 'driving';
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 7000);

        try {
            const baseQueryUrl = `${this.baseUrl}/${profile}/${startLon},${startLat};${endLon},${endLat}?overview=full&geometries=geojson&steps=true&alternatives=true`;
            const fetchMeta = await this._fetchOsrmWithPreference(baseQueryUrl, prefs, mode, controller.signal);
            const { resp, data } = fetchMeta;
            if (!resp.ok) {
                return { success: false, error: `Routing service returned ${resp.status}` };
            }
            if (!data || data.code !== 'Ok' || !data.routes || !data.routes.length) {
                return { success: false, error: data?.message || 'No route found between points.' };
            }

            const rawRoutes = data.routes.map((route) => {
                const coordinates = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
                const rawSteps = route.legs?.[0]?.steps || [];
                const usesFerry = rawSteps.some(s => s.mode === 'ferry');
                const steps = rawSteps.map(s => this._parseOsrmStep(s));
                return {
                    source: 'osrm_online',
                    mode,
                    distance_m: route.distance,
                    duration_s: route.duration,
                    coordinates,
                    steps,
                    usesFerry,
                    viaSummary: NavigatorsRouter.summarizeViaRoads(steps),
                    routeId: NavigatorsRouter.hashRoute(coordinates, 'osrm_online', mode)
                };
            });

            const { routes: parsedRoutes, warnings } = this._applyOnlinePreferencePostProcess(rawRoutes, prefs, mode, fetchMeta);
            const primary = parsedRoutes[0];
            if (!primary || primary.coordinates.length < 2) {
                return { success: false, error: 'Routing service returned unusable geometry.' };
            }
            return {
                success: true,
                source: primary.source,
                mode,
                distance_m: primary.distance_m,
                duration_s: primary.duration_s,
                coordinates: primary.coordinates,
                steps: primary.steps,
                routes: parsedRoutes,
                warnings,
                preferences: prefs
            };
        } catch (e) {
            return { success: false, error: e.name === 'AbortError' ? 'Route request timed out.' : e.message };
        } finally {
            clearTimeout(timeout);
        }
    }

    async routeOnlineMultiStop(waypoints, mode = 'driving', prefsArg = null) {
        const prefs = NavigatorsRouter.normalizePreferences(prefsArg);
        const profile = mode === 'walking' ? 'foot' : 'driving';
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
            const coordParam = waypoints.map(w => `${w.lon},${w.lat}`).join(';');
            const baseQueryUrl = `${this.baseUrl}/${profile}/${coordParam}?overview=full&geometries=geojson&steps=true&alternatives=true`;
            const fetchMeta = await this._fetchOsrmWithPreference(baseQueryUrl, prefs, mode, controller.signal);
            const { resp, data } = fetchMeta;
            if (!resp.ok) {
                return { success: false, error: `Routing service returned ${resp.status}` };
            }
            if (!data || data.code !== 'Ok' || !data.routes?.length) {
                return { success: false, error: data?.message || 'No multi-stop route found.' };
            }
            const rawRoutes = data.routes.map((route) => {
                const coordinates = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
                if (coordinates.length < 2) return null;
                const steps = [];
                const legs = [];
                let usesFerry = false;
                (route.legs || []).forEach((leg, legIndex) => {
                    const startStepIdx = steps.length;
                    const rawLegSteps = leg.steps || [];
                    if (rawLegSteps.some(s => s.mode === 'ferry')) usesFerry = true;
                    const legSteps = rawLegSteps.map(s => this._parseOsrmStep(s));
                    if (legIndex < route.legs.length - 1 && legSteps.length) {
                        const last = legSteps[legSteps.length - 1];
                        if (last.type === 'arrive') {
                            const target = waypoints[legIndex + 1];
                            last.instruction = `Arrive at stop ${legIndex + 1}: ${target?.name || 'Waypoint'}`;
                        }
                    }
                    steps.push(...legSteps);
                    const wp = waypoints[legIndex + 1];
                    legs.push({
                        legIndex,
                        name: wp?.name || `Stop ${legIndex + 1}`,
                        lat: wp?.lat,
                        lon: wp?.lon,
                        distance_m: Number.isFinite(leg.distance) ? leg.distance : 0,
                        duration_s: Number.isFinite(leg.duration) ? leg.duration : 0,
                        startStepIdx,
                        stepCount: legSteps.length
                    });
                });
                return {
                    source: 'osrm_online',
                    mode,
                    distance_m: route.distance,
                    duration_s: route.duration,
                    coordinates,
                    steps,
                    legs,
                    usesFerry,
                    viaSummary: NavigatorsRouter.summarizeViaRoads(steps),
                    routeId: NavigatorsRouter.hashRoute(coordinates, 'osrm_online_multi', mode)
                };
            }).filter(Boolean);

            const { routes: parsedRoutes, warnings } = this._applyOnlinePreferencePostProcess(rawRoutes, prefs, mode, fetchMeta);
            const primary = parsedRoutes[0];
            if (!primary) {
                return { success: false, error: 'Routing service returned unusable geometry.' };
            }
            return {
                success: true,
                ...primary,
                routes: parsedRoutes,
                warnings,
                preferences: prefs
            };
        } catch (e) {
            return { success: false, error: e.name === 'AbortError' ? 'Route request timed out.' : e.message };
        } finally {
            clearTimeout(timeout);
        }
    }

    routeOfflineMultiStop(waypoints, localMap, mode = 'driving', prefsArg = null) {
        const prefs = NavigatorsRouter.normalizePreferences(prefsArg);
        const coordinates = [];
        const steps = [];
        const legs = [];
        const warningSet = new Set();
        let totalDistance = 0;
        let totalDuration = 0;
        for (let i = 0; i < waypoints.length - 1; i++) {
            const from = waypoints[i];
            const to = waypoints[i + 1];
            const legRes = this.routeOffline(from.lat, from.lon, to.lat, to.lon, localMap, mode, prefs);
            if (!legRes || !legRes.success || !Array.isArray(legRes.coordinates) || legRes.coordinates.length < 2) {
                return {
                    success: false,
                    error: legRes?.error || `Offline route unavailable for segment ${i + 1} (${from.name || 'Origin'} to ${to.name || 'Destination'}).`
                };
            }
            (legRes.warnings || []).forEach(w => warningSet.add(w));
            const startCoordIdx = coordinates.length ? coordinates.length - 1 : 0;
            const legCoords = coordinates.length ? legRes.coordinates.slice(1) : legRes.coordinates;
            coordinates.push(...legCoords);
            const startStepIdx = steps.length;
            const legSteps = (legRes.steps || []).map((s) => {
                if (i < waypoints.length - 2 && s.type === 'arrive') {
                    return { ...s, instruction: `Arrive at stop ${i + 1}: ${to.name || 'Waypoint'}` };
                }
                return { ...s };
            });
            steps.push(...legSteps);
            totalDistance += legRes.distance_m || 0;
            totalDuration += legRes.duration_s || 0;
            legs.push({
                legIndex: i,
                name: to.name || `Stop ${i + 1}`,
                lat: to.lat,
                lon: to.lon,
                distance_m: legRes.distance_m || 0,
                duration_s: legRes.duration_s || 0,
                startCoordIdx,
                endCoordIdx: coordinates.length - 1,
                startStepIdx,
                stepCount: legSteps.length
            });
        }
        const primary = {
            source: 'offline_astar',
            mode,
            distance_m: totalDistance,
            duration_s: totalDuration,
            coordinates,
            steps,
            legs,
            preference: prefs.preference,
            viaSummary: NavigatorsRouter.summarizeViaRoads(steps),
            routeId: NavigatorsRouter.hashRoute(coordinates, 'offline_astar_multi', mode)
        };
        return { success: true, ...primary, routes: [primary], warnings: Array.from(warningSet), preferences: prefs };
    }

    routeOffline(startLat, startLon, endLat, endLon, localMap, mode = 'driving', prefsArg = null) {
        const prefs = NavigatorsRouter.normalizePreferences(prefsArg);
        const roads = localMap.data.roads;
        const origin = localMap.data.origin;
        const metersPerDegree = localMap.metersPerDegree;
        const lonScale = localMap.lonScale;
        const assumedSpeedMps = mode === 'walking' ? 1.35 : 8.33;

        const startENU = [(startLon - origin.lon) * lonScale, (startLat - origin.lat) * metersPerDegree];
        const endENU = [(endLon - origin.lon) * lonScale, (endLat - origin.lat) * metersPerDegree];

        const createNode = () => ({ x: 0, y: 0, neighbors: [] });
        const grow = (nodes, count) => {
            for (let i = 0; i < count; i++) nodes.push(createNode());
        };

        const metric = {
            cellSize: 18.0,
            cells: new Map(),
            add(id, nodes) {
                const key = `${Math.floor(nodes[id].x / this.cellSize)}:${Math.floor(nodes[id].y / this.cellSize)}`;
                let bucket = this.cells.get(key);
                if (!bucket) this.cells.set(key, bucket = []);
                bucket.push(id);
            },
            find(x, y, nodes) {
                const cx = Math.floor(x / this.cellSize);
                const cy = Math.floor(y / this.cellSize);
                let best = -1;
                let bestSq = this.cellSize * this.cellSize;
                for (let gx = cx - 1; gx <= cx + 1; gx++) {
                    for (let gy = cy - 1; gy <= cy + 1; gy++) {
                        const bucket = this.cells.get(`${gx}:${gy}`);
                        if (!bucket) continue;
                        for (const id of bucket) {
                            const dx = nodes[id].x - x, dy = nodes[id].y - y;
                            const sq = dx * dx + dy * dy;
                            if (sq <= bestSq) { bestSq = sq; best = id; }
                        }
                    }
                }
                return best;
            }
        };

        const nodes = [];
        let nodeCount = 0;

        function getOrCreateNode(x, y) {
            const existing = metric.find(x, y, nodes);
            if (existing >= 0) return existing;
            if (nodeCount >= nodes.length) grow(nodes, Math.max(256, nodes.length));
            const id = nodeCount++;
            nodes[id].x = x;
            nodes[id].y = y;
            nodes[id].neighbors.length = 0;
            metric.add(id, nodes);
            return id;
        }

        const nonMotorHighways = new Set(['footway', 'pedestrian', 'steps', 'path', 'cycleway', 'bridleway']);
        const motorRestricted = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
        const blockedAccess = new Set(['no', 'private', 'restricted', 'customers', 'delivery']);
        let maxSpeedMps = assumedSpeedMps;
        let hasTollMetadata = false;
        let skippedAvoidedRoad = false;

        for (let rIdx = 0; rIdx < roads.length; rIdx++) {
            const road = roads[rIdx];
            if (!road.points || road.points.length < 2) continue;
            if (blockedAccess.has(road.access)) continue;
            if (road.toll) hasTollMetadata = true;
            const hw = road.highway || '';
            const isFerry = Boolean(road.ferry || road.route === 'ferry' || hw === 'ferry');
            const isHighway = motorRestricted.has(hw);
            const isToll = road.toll === 'yes' || road.toll === 'true';

            if (mode === 'walking') {
                if (road.foot === 'no' || road.foot === 'private') continue;
                if (isHighway && road.foot !== 'yes' && road.foot !== 'designated' && road.foot !== 'permissive') continue;
            } else {
                if (road.motor_vehicle === 'no' || road.motor_vehicle === 'private' || road.vehicle === 'no' || road.vehicle === 'private') continue;
                if (nonMotorHighways.has(hw) && road.motor_vehicle !== 'yes' && road.vehicle !== 'yes') continue;
            }

            const avoided = (prefs.avoidTolls && isToll) ||
                (mode !== 'walking' && prefs.avoidHighways && isHighway) ||
                (prefs.avoidFerries && isFerry);
            if (avoided && prefs.avoidMode === 'strict') {
                skippedAvoidedRoad = true;
                continue;
            }

            const speed = mode === 'walking'
                ? assumedSpeedMps
                : (Number.isFinite(road.speed_limit) && road.speed_limit > 0 ? Math.min(36, road.speed_limit / 3.6) : assumedSpeedMps);
            if (speed > maxSpeedMps) maxSpeedMps = speed;
            const oneWayDir = road.one_way === -1 || road.one_way === '-1'
                ? -1
                : (road.one_way === true || road.one_way === 'yes' || road.junction === 'roundabout' ? 1 : 0);
            const roadKey = String(road.id || rIdx);
            const penaltyFactor = avoided ? 12 : 1;

            let prevNodeId = getOrCreateNode(road.points[0][0], road.points[0][1]);
            for (let i = 1; i < road.points.length; i++) {
                const currNodeId = getOrCreateNode(road.points[i][0], road.points[i][1]);
                if (currNodeId !== prevNodeId) {
                    const dist = Math.hypot(nodes[currNodeId].x - nodes[prevNodeId].x, nodes[currNodeId].y - nodes[prevNodeId].y);
                    const edge = {
                        id: currNodeId,
                        dist,
                        roadName: road.name,
                        speed,
                        roadKey,
                        penaltyFactor,
                        avoidedViolation: avoided,
                        isToll,
                        isHighway,
                        isFerry
                    };
                    if (mode === 'walking' || oneWayDir === 0) {
                        nodes[prevNodeId].neighbors.push(edge);
                        nodes[currNodeId].neighbors.push({ ...edge, id: prevNodeId });
                    } else if (oneWayDir === 1) {
                        nodes[prevNodeId].neighbors.push(edge);
                    } else {
                        nodes[currNodeId].neighbors.push({ ...edge, id: prevNodeId });
                    }
                }
                prevNodeId = currNodeId;
            }
        }

        const builtNodes = nodeCount;

        if (builtNodes < 2) {
            return {
                success: false,
                error: skippedAvoidedRoad
                    ? 'No offline road path satisfies the selected strict avoidance filters.'
                    : 'Insufficient accessible road vertices to compute offline route.'
            };
        }

        let startNode = -1, endNode = -1;
        let minStartDist = Infinity, minEndDist = Infinity;

        for (let i = 0; i < builtNodes; i++) {
            const n = nodes[i];
            const dStart = Math.hypot(n.x - startENU[0], n.y - startENU[1]);
            const dEnd = Math.hypot(n.x - endENU[0], n.y - endENU[1]);
            if (dStart < minStartDist) { minStartDist = dStart; startNode = i; }
            if (dEnd < minEndDist) { minEndDist = dEnd; endNode = i; }
        }

        if (minStartDist > 850 || minEndDist > 850) {
            return {
                success: false,
                error: skippedAvoidedRoad
                    ? 'No offline path avoids the selected road types near your origin or destination.'
                    : 'Offline routing covers downloaded regions only. Download this area first.'
            };
        }

        if (startNode === endNode) {
            return { success: false, error: 'No connected local road path between these points.' };
        }

        const heuristicDivisor = prefs.preference === 'fastest' ? Math.min(36, maxSpeedMps) : 1;
        const solveAStar = (detourKeys) => {
            const openSet = new Set([startNode]);
            const cameFrom = new Map();
            const cameFromEdge = new Map();
            const gScore = new Map([[startNode, 0]]);
            const fScore = new Map([[startNode, Math.hypot(nodes[startNode].x - nodes[endNode].x, nodes[startNode].y - nodes[endNode].y) / heuristicDivisor]]);
            let iterations = 0;
            const maxIterations = 24000;

            while (openSet.size > 0 && iterations++ < maxIterations) {
                let current = -1;
                let lowestF = Infinity;
                for (const nodeId of openSet) {
                    if ((fScore.get(nodeId) ?? Infinity) < lowestF) {
                        lowestF = fScore.get(nodeId);
                        current = nodeId;
                    }
                }
                if (current === -1) break;
                if (current === endNode) {
                    const pathNodeIds = [current];
                    const pathEdges = [];
                    let walker = current;
                    while (cameFrom.has(walker)) {
                        pathEdges.unshift(cameFromEdge.get(walker) || null);
                        walker = cameFrom.get(walker);
                        pathNodeIds.unshift(walker);
                    }

                    const coords = [[startLat, startLon]];
                    let pathDist = 0;
                    let totalDur = (minStartDist + minEndDist) / assumedSpeedMps;
                    const usedRoadKeys = new Set();
                    let avoidedUsed = false;

                    for (const id of pathNodeIds) {
                        const n = nodes[id];
                        coords.push([origin.lat + n.y / metersPerDegree, origin.lon + n.x / lonScale]);
                    }
                    coords.push([endLat, endLon]);

                    for (const edge of pathEdges) {
                        if (!edge) continue;
                        pathDist += edge.dist;
                        totalDur += edge.dist / (edge.speed || assumedSpeedMps);
                        usedRoadKeys.add(edge.roadKey);
                        if (edge.avoidedViolation) avoidedUsed = true;
                    }
                    const totalDist = minStartDist + pathDist + minEndDist;

                    const firstEdge = pathEdges[0];
                    const departDist = minStartDist + (firstEdge ? firstEdge.dist : 0);
                    const departSpeed = firstEdge?.speed || assumedSpeedMps;
                    const steps = [{
                        instruction: firstEdge?.roadName ? `Head on ${firstEdge.roadName}` : 'Head along the local road network',
                        type: 'depart',
                        modifier: '',
                        roadName: firstEdge?.roadName || (pathEdges.find(e => e && e.roadName)?.roadName || ''),
                        distance_m: Math.round(departDist),
                        duration_s: Math.round(departDist / departSpeed),
                        location: coords[0]
                    }];
                    let lastRoad = firstEdge?.roadName || '';
                    let pendingEdge = null;
                    for (let i = 1; i < pathEdges.length; i++) {
                        const edge = pathEdges[i];
                        if (!edge || !edge.roadName) continue;
                        const segSpeed = edge.speed || assumedSpeedMps;
                        const segDur = edge.dist / segSpeed;
                        if (edge.roadName === lastRoad && pendingEdge) {
                            pendingEdge.distance_m += edge.dist;
                            pendingEdge.duration_s += segDur;
                            continue;
                        }
                        lastRoad = edge.roadName;
                        pendingEdge = {
                            instruction: `Continue on ${edge.roadName}`,
                            type: 'continue',
                            modifier: 'straight',
                            roadName: edge.roadName,
                            distance_m: edge.dist,
                            duration_s: segDur,
                            location: coords[i + 1]
                        };
                        steps.push(pendingEdge);
                    }
                    for (const s of steps) {
                        s.distance_m = Math.round(s.distance_m);
                        s.duration_s = Math.round(s.duration_s);
                    }
                    steps.push({
                        instruction: 'Arrive at destination',
                        type: 'arrive',
                        modifier: '',
                        distance_m: Math.round(minEndDist),
                        duration_s: Math.round(minEndDist / assumedSpeedMps),
                        location: [endLat, endLon]
                    });

                    return {
                        route: {
                            source: 'local_astar',
                            mode,
                            preference: prefs.preference,
                            distance_m: Math.round(totalDist),
                            duration_s: Math.max(15, Math.round(totalDur)),
                            coordinates: coords,
                            steps,
                            viaSummary: NavigatorsRouter.summarizeViaRoads(steps),
                            avoidedUsed,
                            routeId: NavigatorsRouter.hashRoute(coords, 'local_astar', mode)
                        },
                        usedRoadKeys
                    };
                }

                openSet.delete(current);
                const currNode = nodes[current];
                const currentG = gScore.get(current);
                if (!Number.isFinite(currentG)) continue;
                for (const neighbor of currNode.neighbors) {
                    const neighborId = neighbor.id;
                    const baseWeight = prefs.preference === 'fastest'
                        ? neighbor.dist / (neighbor.speed || assumedSpeedMps)
                        : neighbor.dist;
                    const detourMult = detourKeys && detourKeys.has(neighbor.roadKey) ? 2.8 : 1;
                    const stepCost = baseWeight * (neighbor.penaltyFactor || 1) * detourMult;
                    const tentativeG = currentG + stepCost;
                    if (!gScore.has(neighborId) || tentativeG < gScore.get(neighborId)) {
                        cameFrom.set(neighborId, current);
                        cameFromEdge.set(neighborId, neighbor);
                        gScore.set(neighborId, tentativeG);
                        const h = Math.hypot(nodes[neighborId].x - nodes[endNode].x, nodes[neighborId].y - nodes[endNode].y) / heuristicDivisor;
                        fScore.set(neighborId, tentativeG + h);
                        openSet.add(neighborId);
                    }
                }
            }
            return null;
        };

        const firstPass = solveAStar(null);
        if (!firstPass) {
            return {
                success: false,
                error: skippedAvoidedRoad
                    ? 'No offline path avoids the selected road types.'
                    : 'No connected path found within the downloaded local road network.'
            };
        }

        const warnings = [];
        if (prefs.avoidTolls && !hasTollMetadata) {
            warnings.push('Toll metadata unavailable in downloaded map; toll avoidance cannot be guaranteed.');
        }
        if (firstPass.route.avoidedUsed) {
            warnings.push('Preferred avoidance could not be fully satisfied; showing penalized fallback path.');
        }

        const routes = [firstPass.route];
        if (firstPass.usedRoadKeys.size >= 1) {
            const secondPass = solveAStar(firstPass.usedRoadKeys);
            if (secondPass && secondPass.route.routeId !== firstPass.route.routeId) {
                const distDiff = Math.abs(secondPass.route.distance_m - firstPass.route.distance_m);
                const durDiff = Math.abs(secondPass.route.duration_s - firstPass.route.duration_s);
                if (distDiff >= 60 || durDiff >= 5 || secondPass.route.viaSummary !== firstPass.route.viaSummary) {
                    routes.push(secondPass.route);
                }
            }
        }

        return {
            success: true,
            ...firstPass.route,
            routes,
            warnings,
            preferences: prefs
        };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { NavigatorsRouter, geoMeters };
} else if (typeof window !== 'undefined') {
    window.NavigatorsRouter = NavigatorsRouter;
    window.geoMeters = geoMeters;
}
