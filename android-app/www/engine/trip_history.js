((root, factory) => {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.XMapsTripHistory = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), () => {
    const MAX_TRACK_POINTS = 2500;
    const ALLOWED_RETENTION_DAYS = [0, 7, 30, 90, 365];

    function nonNeg(val, fallback = 0) {
        const n = Number(val);
        return Number.isFinite(n) && n >= 0 ? n : fallback;
    }

    function normalizePointPlace(p, fallbackName = 'Unknown') {
        if (!p || typeof p !== 'object') return { name: fallbackName, lat: null, lon: null };
        const lat = Number(p.lat);
        const lon = Number(p.lon);
        const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 80) : fallbackName;
        if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -85 && lat <= 85 && lon >= -180 && lon <= 180) {
            return { name, lat, lon };
        }
        return { name, lat: null, lon: null };
    }

    function normalizeStops(stops) {
        if (!Array.isArray(stops)) return [];
        return stops.slice(0, 12).map(s => ({
            ...normalizePointPlace(s, 'Stop'),
            status: s?.status === 'completed' || s?.status === 'skipped' ? s.status : 'pending'
        }));
    }

    function normalizeTrackPoints(pts) {
        if (!Array.isArray(pts)) return [];
        const out = [];
        for (let i = 0; i < pts.length && out.length < MAX_TRACK_POINTS; i++) {
            const pt = pts[i];
            if (!Array.isArray(pt) || pt.length < 2) continue;
            const lat = Number(pt[0]);
            const lon = Number(pt[1]);
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) continue;
            const ts = Number.isFinite(Number(pt[2])) ? Math.round(Number(pt[2])) : 0;
            const isGnss = pt[3] === 0 ? 0 : 1;
            out.push([lat, lon, ts, isGnss]);
        }
        return out;
    }

    function normalizeTripSettings(raw) {
        const obj = raw && typeof raw === 'object' ? raw : {};
        const recordingEnabled = obj.tripRecordingEnabled !== false && obj.recordingEnabled !== false;
        const rawDays = Number(obj.tripRetentionDays ?? obj.retentionDays);
        const retentionDays = ALLOWED_RETENTION_DAYS.includes(rawDays) ? rawDays : 90;
        return { recordingEnabled, retentionDays };
    }

    function normalizeTripRecord(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const endedMs = (typeof raw.endedAt === 'number' && Number.isFinite(raw.endedAt))
            ? raw.endedAt
            : (Date.parse(raw.endedAt || '') || Date.now());
        const startedMs = (typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt))
            ? raw.startedAt
            : (Date.parse(raw.startedAt || '') || endedMs);
        const safeStartMs = Math.min(startedMs, endedMs);
        const gnssDistanceMeters = nonNeg(raw.gnssDistanceMeters, 0);
        const drDistanceMeters = nonNeg(raw.drDistanceMeters, 0);
        const summed = gnssDistanceMeters + drDistanceMeters;
        const actualDistanceMeters = Number.isFinite(Number(raw.actualDistanceMeters)) && Number(raw.actualDistanceMeters) >= summed
            ? Number(raw.actualDistanceMeters)
            : summed;
        const durationSec = Number.isFinite(Number(raw.durationSec)) && Number(raw.durationSec) >= 0
            ? Number(raw.durationSec)
            : Math.max(0, (endedMs - safeStartMs) / 1000);
        const outageDurationSec = Math.min(durationSec, nonNeg(raw.outageDurationSec, 0));
        const avgSpeedMps = durationSec > 0 && actualDistanceMeters > 0 ? actualDistanceMeters / durationSec : null;
        const rawMax = raw.maxReliableSpeedMps;
        const maxReliableSpeedMps = (rawMax !== null && rawMax !== undefined && Number.isFinite(Number(rawMax)) && Number(rawMax) >= 0)
            ? Number(rawMax)
            : null;
        const rawEstCost = raw.estimatedCost;
        const estimatedCost = (rawEstCost !== null && rawEstCost !== undefined && Number.isFinite(Number(rawEstCost)) && Number(rawEstCost) >= 0)
            ? Math.round(Number(rawEstCost) * 100) / 100
            : null;
        const rawActual = raw.actualExpense;
        const actualExpense = (rawActual !== null && rawActual !== undefined && Number.isFinite(Number(rawActual)) && Number(rawActual) >= 0)
            ? Math.round(Number(rawActual) * 100) / 100
            : null;
        const currency = typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim().toUpperCase() : 'INR';
        const fuelType = typeof raw.fuelType === 'string' && raw.fuelType.trim() ? raw.fuelType.trim().toLowerCase() : null;
        return {
            id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `trip_${endedMs}`,
            startedAt: new Date(safeStartMs).toISOString(),
            endedAt: new Date(endedMs).toISOString(),
            status: raw.status === 'completed' ? 'completed' : 'ended',
            mode: raw.mode === 'walking' ? 'walking' : 'driving',
            origin: normalizePointPlace(raw.origin, 'Start'),
            destination: normalizePointPlace(raw.destination, 'Destination'),
            stops: normalizeStops(raw.stops),
            actualDistanceMeters,
            gnssDistanceMeters,
            drDistanceMeters,
            durationSec,
            outageDurationSec,
            avgSpeedMps,
            maxReliableSpeedMps,
            estimatedCost,
            actualExpense,
            currency,
            fuelType,
            trackPoints: normalizeTrackPoints(raw.trackPoints)
        };
    }

    function timestampMs(value) {
        if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
        return Date.parse(value || '') || 0;
    }

    function periodCutoffMs(period, now = Date.now()) {
        const d = new Date(now);
        if (period === 'daily' || period === 'today') {
            return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        }
        if (period === 'weekly' || period === 'week') {
            return now - 7 * 86400000;
        }
        if (period === 'monthly' || period === 'month') {
            return now - 30 * 86400000;
        }
        return -Infinity;
    }

    function filterTrips(trips, { query = '', dateFilter = 'all', now = Date.now() } = {}) {
        const list = Array.isArray(trips) ? trips : [];
        const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
        const cutoff = periodCutoffMs(dateFilter, now);
        return list.filter(t => {
            if (!t) return false;
            const tMs = timestampMs(t.endedAt || t.startedAt);
            if (cutoff > -Infinity && tMs < cutoff) return false;
            if (!q) return true;
            const dateStr = new Date(tMs).toISOString().slice(0, 10);
            const stopNames = (t.stops || []).map(s => s.name || '').join(' ');
            const hay = `${t.origin?.name || ''} ${t.destination?.name || ''} ${stopNames} ${t.mode || ''} ${t.status || ''} ${dateStr}`.toLowerCase();
            return hay.includes(q);
        });
    }

    function computeAnalytics(trips, period = 'lifetime', now = Date.now()) {
        const filtered = filterTrips(trips, { dateFilter: period, now });
        let totalDistanceMeters = 0;
        let gnssDistanceMeters = 0;
        let drDistanceMeters = 0;
        let totalDurationSec = 0;
        let outageDurationSec = 0;
        let completedCount = 0;
        let endedCount = 0;
        let maxReliableSpeedMps = null;
        let estimatedCostTotal = 0;
        let actualExpenseTotal = 0;

        for (let i = 0; i < filtered.length; i++) {
            const t = filtered[i];
            totalDistanceMeters += nonNeg(t.actualDistanceMeters, 0);
            gnssDistanceMeters += nonNeg(t.gnssDistanceMeters, 0);
            drDistanceMeters += nonNeg(t.drDistanceMeters, 0);
            totalDurationSec += nonNeg(t.durationSec, 0);
            outageDurationSec += nonNeg(t.outageDurationSec, 0);
            if (Number.isFinite(t.estimatedCost) && t.estimatedCost >= 0) estimatedCostTotal += t.estimatedCost;
            if (Number.isFinite(t.actualExpense) && t.actualExpense >= 0) actualExpenseTotal += t.actualExpense;
            if (t.status === 'completed') completedCount++;
            else endedCount++;
            if (t.maxReliableSpeedMps !== null && t.maxReliableSpeedMps !== undefined && Number.isFinite(Number(t.maxReliableSpeedMps))) {
                const spd = Number(t.maxReliableSpeedMps);
                if (maxReliableSpeedMps === null || spd > maxReliableSpeedMps) {
                    maxReliableSpeedMps = spd;
                }
            }
        }

        const avgSpeedMps = totalDurationSec > 0 && totalDistanceMeters > 0
            ? totalDistanceMeters / totalDurationSec
            : null;

        return {
            period,
            tripCount: filtered.length,
            completedCount,
            endedCount,
            totalDistanceMeters,
            gnssDistanceMeters,
            drDistanceMeters,
            totalDurationSec,
            outageDurationSec,
            avgSpeedMps,
            maxReliableSpeedMps,
            estimatedCostTotal: Math.round(estimatedCostTotal * 100) / 100,
            actualExpenseTotal: Math.round(actualExpenseTotal * 100) / 100
        };
    }

    function filterExpiredTrips(trips, retentionDays, now = Date.now()) {
        const list = Array.isArray(trips) ? trips : [];
        if (!Number.isFinite(Number(retentionDays)) || Number(retentionDays) <= 0) {
            return { kept: list, expiredIds: [] };
        }
        const cutoff = now - Number(retentionDays) * 86400000;
        const kept = [];
        const expiredIds = [];
        for (let i = 0; i < list.length; i++) {
            const t = list[i];
            const ms = timestampMs(t?.endedAt || t?.startedAt);
            if (ms > 0 && ms < cutoff) expiredIds.push(t.id);
            else kept.push(t);
        }
        return { kept, expiredIds };
    }

    function haversineMeters(lat1, lon1, lat2, lon2) {
        const R = 6371000;
        const p1 = lat1 * Math.PI / 180;
        const p2 = lat2 * Math.PI / 180;
        const dp = (lat2 - lat1) * Math.PI / 180;
        const dl = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dp / 2) * Math.sin(dp / 2)
            + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function createSession({ mode = 'driving', origin = null, destination = null, stops = [], startedAt = null, initialFix = null } = {}) {
        const startMs = startedAt ? (Date.parse(startedAt) || Date.now()) : Date.now();
        const safeOrigin = normalizePointPlace(origin || (initialFix ? { name: 'Current location', lat: initialFix.lat, lon: initialFix.lon } : null), 'Current location');
        const safeDest = normalizePointPlace(destination, 'Destination');
        const hasInitFix = initialFix && Number.isFinite(Number(initialFix.lat)) && Number.isFinite(Number(initialFix.lon));
        const trackPoints = hasInitFix ? [[Number(initialFix.lat), Number(initialFix.lon), startMs, 1]] : [];
        return {
            id: `trip_${startMs}`,
            startedAt: new Date(startMs).toISOString(),
            startMs,
            mode: mode === 'walking' ? 'walking' : 'driving',
            origin: safeOrigin,
            destination: safeDest,
            stops: normalizeStops(stops),
            gnssDistanceMeters: 0,
            drDistanceMeters: 0,
            outageDurationSec: 0,
            maxReliableSpeedMps: null,
            trackPoints,
            _lastLat: hasInitFix ? Number(initialFix.lat) : null,
            _lastLon: hasInitFix ? Number(initialFix.lon) : null,
            _lastTsMs: hasInitFix ? startMs : null,
            _lastTrackLat: hasInitFix ? Number(initialFix.lat) : null,
            _lastTrackLon: hasInitFix ? Number(initialFix.lon) : null,
            _lastTrackTsMs: hasInitFix ? startMs : 0,
            _lastGnssFlag: hasInitFix ? 1 : null
        };
    }

    function recordStep(session, payload, nowMs = Date.now()) {
        if (!session || !payload) return session;
        const lat = Number(payload.estimated_lat);
        const lon = Number(payload.estimated_lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
            return session;
        }
        const tsMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
        const isGnss = Boolean(payload.gnss_available && payload.gnss_state !== 'DEAD_RECKONING');
        const gnssFlag = isGnss ? 1 : 0;

        if (session._lastLat !== null && session._lastLon !== null && session._lastTsMs !== null) {
            const dtSec = Math.max(0, (tsMs - session._lastTsMs) / 1000);
            const dist = haversineMeters(session._lastLat, session._lastLon, lat, lon);
            if (dtSec > 0 && dist <= Math.max(80, dtSec * 120)) {
                if (isGnss) {
                    session.gnssDistanceMeters += dist;
                } else {
                    session.drDistanceMeters += dist;
                }
            }
            if (!isGnss && dtSec > 0 && dtSec <= 30) {
                session.outageDurationSec += dtSec;
            }
        }
        session._lastLat = lat;
        session._lastLon = lon;
        session._lastTsMs = tsMs;

        const speedVal = Number(payload.speed);
        const speedTrusted = Boolean(
            !payload.walking
                ? (payload.speed_confident || (payload.gnss_available && Number.isFinite(payload.gnss_accuracy) && payload.gnss_accuracy <= 25))
                : (payload.gnss_available && Number.isFinite(payload.gnss_accuracy) && payload.gnss_accuracy <= 20)
        );
        if (speedTrusted && Number.isFinite(speedVal) && speedVal >= 0 && speedVal <= 100) {
            if (session.maxReliableSpeedMps === null || speedVal > session.maxReliableSpeedMps) {
                session.maxReliableSpeedMps = speedVal;
            }
        }

        const shouldAppendPoint = session.trackPoints.length === 0
            || session._lastGnssFlag !== gnssFlag
            || (tsMs - (session._lastTrackTsMs || 0)) >= 5000
            || (session._lastTrackLat !== null && haversineMeters(session._lastTrackLat, session._lastTrackLon, lat, lon) >= 8);

        if (shouldAppendPoint && session.trackPoints.length < MAX_TRACK_POINTS) {
            session.trackPoints.push([lat, lon, Math.round(tsMs), gnssFlag]);
            session._lastTrackLat = lat;
            session._lastTrackLon = lon;
            session._lastTrackTsMs = tsMs;
            session._lastGnssFlag = gnssFlag;
        }
        return session;
    }

    function finalizeSession(session, { status = 'ended', stops = null, endedAt = null } = {}) {
        if (!session) return null;
        const endMs = endedAt ? (Date.parse(endedAt) || Date.now()) : Date.now();
        const safeEndMs = Math.max(session.startMs || endMs, endMs);
        if (session._lastLat !== null && session._lastLon !== null && session.trackPoints.length < MAX_TRACK_POINTS) {
            const lastPt = session.trackPoints[session.trackPoints.length - 1];
            if (!lastPt || lastPt[0] !== session._lastLat || lastPt[1] !== session._lastLon) {
                session.trackPoints.push([session._lastLat, session._lastLon, Math.round(safeEndMs), session._lastGnssFlag ?? 1]);
            }
        }
        const durationSec = Math.max(0, (safeEndMs - (session.startMs || safeEndMs)) / 1000);
        return normalizeTripRecord({
            id: session.id,
            startedAt: session.startedAt,
            endedAt: new Date(safeEndMs).toISOString(),
            status: status === 'completed' ? 'completed' : 'ended',
            mode: session.mode,
            origin: session.origin,
            destination: session.destination,
            stops: stops || session.stops,
            gnssDistanceMeters: session.gnssDistanceMeters,
            drDistanceMeters: session.drDistanceMeters,
            actualDistanceMeters: session.gnssDistanceMeters + session.drDistanceMeters,
            durationSec,
            outageDurationSec: Math.min(durationSec, session.outageDurationSec),
            maxReliableSpeedMps: session.maxReliableSpeedMps,
            trackPoints: session.trackPoints
        });
    }

    function csvCell(val) {
        if (val === null || val === undefined) return '';
        const s = String(val);
        if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
        return s;
    }

    function tripsToCsv(trips) {
        const list = Array.isArray(trips) ? trips : [];
        const header = [
            'id', 'startedAt', 'endedAt', 'status', 'mode', 'origin', 'destination', 'stops',
            'actualDistanceMeters', 'gnssDistanceMeters', 'drDistanceMeters',
            'durationSec', 'outageDurationSec', 'avgSpeedMps', 'maxReliableSpeedMps',
            'currency', 'fuelType', 'estimatedCost', 'actualExpense'
        ].join(',');
        const rows = list.map(raw => {
            const t = normalizeTripRecord(raw);
            if (!t) return '';
            const stops = (t.stops || []).map(s => s.name || '').filter(Boolean).join('; ');
            return [
                csvCell(t.id),
                csvCell(t.startedAt),
                csvCell(t.endedAt),
                csvCell(t.status),
                csvCell(t.mode),
                csvCell(t.origin?.name || ''),
                csvCell(t.destination?.name || ''),
                csvCell(stops),
                csvCell(Math.round(t.actualDistanceMeters * 100) / 100),
                csvCell(Math.round(t.gnssDistanceMeters * 100) / 100),
                csvCell(Math.round(t.drDistanceMeters * 100) / 100),
                csvCell(Math.round(t.durationSec * 10) / 10),
                csvCell(Math.round(t.outageDurationSec * 10) / 10),
                csvCell(t.avgSpeedMps !== null ? Math.round(t.avgSpeedMps * 1000) / 1000 : ''),
                csvCell(t.maxReliableSpeedMps !== null ? Math.round(t.maxReliableSpeedMps * 1000) / 1000 : ''),
                csvCell(t.currency || 'INR'),
                csvCell(t.fuelType || ''),
                csvCell(t.estimatedCost !== null ? t.estimatedCost : ''),
                csvCell(t.actualExpense !== null ? t.actualExpense : '')
            ].join(',');
        }).filter(Boolean);
        return [header, ...rows].join('\n');
    }

    function xmlEscape(val) {
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    function tripToGpx(rawTrip) {
        const t = normalizeTripRecord(rawTrip);
        if (!t) return '';
        const name = `${t.origin?.name || 'Origin'} -> ${t.destination?.name || 'Destination'}`;
        const trkpts = (t.trackPoints || []).map(pt => {
            const iso = pt[2] > 0 ? new Date(pt[2]).toISOString() : t.startedAt;
            const src = pt[3] === 0 ? 'dr' : 'gnss';
            return `      <trkpt lat="${pt[0].toFixed(6)}" lon="${pt[1].toFixed(6)}"><time>${xmlEscape(iso)}</time><extensions><source>${src}</source></extensions></trkpt>`;
        }).join('\n');
        return [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<gpx version="1.1" creator="X MAPS" xmlns="http://www.topografix.com/GPX/1/1">',
            `  <metadata><name>${xmlEscape(name)}</name><time>${xmlEscape(t.startedAt)}</time></metadata>`,
            `  <trk><name>${xmlEscape(name)}</name><type>${xmlEscape(t.mode)}</type><trkseg>`,
            trkpts,
            '    </trkseg></trk>',
            '</gpx>'
        ].join('\n');
    }

    return {
        MAX_TRACK_POINTS,
        ALLOWED_RETENTION_DAYS,
        normalizeTripSettings,
        normalizeTripRecord,
        filterTrips,
        computeAnalytics,
        filterExpiredTrips,
        tripsToCsv,
        tripToGpx,
        createSession,
        recordStep,
        finalizeSession
    };
});
