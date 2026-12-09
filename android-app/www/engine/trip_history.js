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
        const endedMs = Date.parse(raw.endedAt || '') || Date.now();
        const startedMs = Date.parse(raw.startedAt || '') || endedMs;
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
            trackPoints: normalizeTrackPoints(raw.trackPoints)
        };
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
            const tMs = Date.parse(t.endedAt || t.startedAt || '') || 0;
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

        for (let i = 0; i < filtered.length; i++) {
            const t = filtered[i];
            totalDistanceMeters += nonNeg(t.actualDistanceMeters, 0);
            gnssDistanceMeters += nonNeg(t.gnssDistanceMeters, 0);
            drDistanceMeters += nonNeg(t.drDistanceMeters, 0);
            totalDurationSec += nonNeg(t.durationSec, 0);
            outageDurationSec += nonNeg(t.outageDurationSec, 0);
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
            maxReliableSpeedMps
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
            const ms = Date.parse(t?.endedAt || t?.startedAt || '') || 0;
            if (ms > 0 && ms < cutoff) expiredIds.push(t.id);
            else kept.push(t);
        }
        return { kept, expiredIds };
    }

    return {
        MAX_TRACK_POINTS,
        ALLOWED_RETENTION_DAYS,
        normalizeTripSettings,
        normalizeTripRecord,
        filterTrips,
        computeAnalytics,
        filterExpiredTrips
    };
});
