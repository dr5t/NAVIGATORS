(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.XMapsTrafficService = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const TRAFFIC_PREF_KEY = 'xmaps_traffic_prefs_v1';

    function normalizeTrafficConfig(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const endpointUrl = typeof o.endpointUrl === 'string' ? o.endpointUrl.trim() : '';
        const apiKey = typeof o.apiKey === 'string' ? o.apiKey.trim() : '';
        let safeUrl = '';
        try {
            const parsed = new URL(endpointUrl);
            if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash) safeUrl = parsed.href;
        } catch {}
        return {
            enabled: Boolean(o.enabled),
            endpointUrl: safeUrl,
            apiKey
        };
    }

    function validCoord(c) {
        return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 85 && Math.abs(c[1]) <= 180;
    }

    function classifySegment(seg) {
        const freeFlow = Number(seg?.freeFlowKmh);
        const speed = Number(seg?.speedKmh);
        if (seg?.closed === true || speed === 0) return 'closed';
        if (!Number.isFinite(freeFlow) || freeFlow <= 0 || !Number.isFinite(speed) || speed < 0) return null;
        const ratio = speed / freeFlow;
        if (ratio < 0.45) return 'heavy';
        if (ratio < 0.78) return 'moderate';
        return 'free';
    }

    function segmentColor(level) {
        if (level === 'closed') return '#7F1D1D';
        if (level === 'heavy') return '#D93025';
        if (level === 'moderate') return '#F59E0B';
        return '#1E8E3E';
    }

    async function fetchRouteTrafficOverlay({ coords = [], config = null, isOnline = true, signal = null } = {}) {
        const cfg = normalizeTrafficConfig(config);
        if (!isOnline) {
            return {
                available: false,
                reason: 'Offline: live traffic feed unavailable; using baseline road speeds.',
                segments: []
            };
        }
        if (!cfg.enabled || !cfg.endpointUrl) {
            return {
                available: false,
                reason: 'No authorized live traffic endpoint configured; using baseline speeds.',
                segments: []
            };
        }
        if (!Array.isArray(coords) || coords.length < 2) {
            return { available: false, reason: 'Route geometry required for traffic check.', segments: [] };
        }
        let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
        coords.forEach(c => {
            if (validCoord(c)) {
                if (c[0] < minLat) minLat = c[0];
                if (c[0] > maxLat) maxLat = c[0];
                if (c[1] < minLon) minLon = c[1];
                if (c[1] > maxLon) maxLon = c[1];
            }
        });
        if (!Number.isFinite(minLat) || !Number.isFinite(minLon)) return { available: false, reason: 'Invalid route coordinates.', segments: [] };
        const url = new URL(cfg.endpointUrl);
        url.searchParams.set('bbox', `${minLat.toFixed(5)},${minLon.toFixed(5)},${maxLat.toFixed(5)},${maxLon.toFixed(5)}`);
        const headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, 8000);
        let payload;
        try {
            const resp = await fetch(url.href, { headers, signal: controller.signal, redirect: 'error', credentials: 'omit' });
            if (!resp?.ok) return { available: false, reason: 'Traffic feed unavailable; using baseline speeds.', segments: [] };
            const maxBytes = 2 * 1024 * 1024;
            if (Number(resp.headers?.get('content-length')) > maxBytes) throw new Error('Traffic response too large');
            if (resp.body?.getReader) {
                const reader = resp.body.getReader();
                const decoder = new TextDecoder();
                let text = '', bytes = 0;
                try {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        bytes += value.byteLength;
                        if (bytes > maxBytes) { await reader.cancel(); throw new Error('Traffic response too large'); }
                        text += decoder.decode(value, { stream: true });
                    }
                    payload = JSON.parse(text + decoder.decode());
                } finally { reader.releaseLock(); }
            } else payload = await resp.json();
        } catch {
            return { available: false, reason: 'Traffic check failed; using baseline speeds.', segments: [] };
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
        const rawList = Array.isArray(payload?.segments) ? payload.segments : (Array.isArray(payload?.features) ? payload.features : []);
        const segments = [];
        for (const item of rawList.slice(0, 1000)) {
            const props = item?.properties || item || {};
            const segCoords = Array.isArray(item?.geometry?.coordinates)
                ? item.geometry.coordinates.slice(0, 2000).map(p => Array.isArray(p) ? [p[1], p[0]] : null)
                : (Array.isArray(props.coords) ? props.coords : null);
            const level = classifySegment(props);
            if (!segCoords || segCoords.length < 2 || segCoords.length > 2000 || !segCoords.every(validCoord) || !level) continue;
            segments.push({
                coords: segCoords,
                level,
                color: segmentColor(level),
                speedKmh: Number(props.speedKmh),
                freeFlowKmh: Number(props.freeFlowKmh),
                delaySec: Number.isFinite(Number(props.delaySec)) ? Math.min(86400, Math.max(0, Number(props.delaySec))) : 0
            });
        }
        const totalDelaySec = segments.reduce((acc, s) => acc + Math.max(0, s.delaySec || 0), 0);
        return {
            available: segments.length > 0,
            reason: segments.length > 0 ? 'Live traffic conditions active' : 'No traffic segments reported for corridor; using baseline speeds.',
            segments,
            totalDelaySec: Math.round(totalDelaySec)
        };
    }

    function pickFasterTrafficRoute(routes, currentRouteIdx = 0) {
        if (!Array.isArray(routes) || routes.length < 2) return null;
        const current = routes[currentRouteIdx];
        if (!current) return null;
        const curDur = Number.isFinite(current.trafficDuration_s) ? current.trafficDuration_s : current.duration_s;
        if (!Number.isFinite(curDur)) return null;
        let bestIdx = -1;
        let bestGain = 0;
        routes.forEach((r, idx) => {
            if (idx === currentRouteIdx) return;
            const d = Number.isFinite(r.trafficDuration_s) ? r.trafficDuration_s : r.duration_s;
            if (!Number.isFinite(d)) return;
            const gain = curDur - d;
            if (gain >= 60 && gain / curDur >= 0.08 && gain > bestGain) {
                bestGain = gain;
                bestIdx = idx;
            }
        });
        return bestIdx >= 0 ? { routeIndex: bestIdx, savedSec: Math.round(bestGain) } : null;
    }

    return {
        TRAFFIC_PREF_KEY,
        normalizeTrafficConfig,
        classifySegment,
        segmentColor,
        fetchRouteTrafficOverlay,
        pickFasterTrafficRoute
    };
});
