(function (root) {
    const VALID_MODES = new Set(['auto', 'light', 'dark']);
    const DEG2RAD = Math.PI / 180;
    const RAD2DEG = 180 / Math.PI;

    function normalizeMode(mode) {
        return VALID_MODES.has(mode) ? mode : 'auto';
    }

    function normalizeDeg360(deg) {
        const mod = deg % 360;
        return mod < 0 ? mod + 360 : mod;
    }

    function solarElevationDeg(dateInput, lat, lon) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
            return null;
        }
        const utcMs = dateInput instanceof Date ? dateInput.getTime() : (Number.isFinite(dateInput) ? dateInput : Date.now());
        if (!Number.isFinite(utcMs)) return null;

        const d = (utcMs / 86400000) - 10957.5;
        const meanLon = normalizeDeg360(280.460 + 0.9856474 * d);
        const meanAnom = normalizeDeg360(357.528 + 0.9856003 * d);
        const eclipLon = (meanLon + 1.915 * Math.sin(meanAnom * DEG2RAD) + 0.020 * Math.sin(2 * meanAnom * DEG2RAD)) * DEG2RAD;
        const obliq = (23.439 - 0.0000004 * d) * DEG2RAD;

        const sinDecl = Math.sin(obliq) * Math.sin(eclipLon);
        const decl = Math.asin(Math.max(-1, Math.min(1, sinDecl)));
        const raRad = Math.atan2(Math.cos(obliq) * Math.sin(eclipLon), Math.cos(eclipLon));
        const raDeg = normalizeDeg360(raRad * RAD2DEG);

        const gmstDeg = normalizeDeg360((18.697374558 + 24.06570982441908 * d) * 15);
        let hourAngleDeg = (gmstDeg + lon - raDeg) % 360;
        if (hourAngleDeg > 180) hourAngleDeg -= 360;
        if (hourAngleDeg < -180) hourAngleDeg += 360;

        const latRad = lat * DEG2RAD;
        const sinAlt = Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(hourAngleDeg * DEG2RAD);
        return Math.asin(Math.max(-1, Math.min(1, sinAlt))) * RAD2DEG;
    }

    function isSolarNight(dateInput, lat, lon) {
        const elev = solarElevationDeg(dateInput, lat, lon);
        return elev === null ? null : elev < -0.833;
    }

    function resolveTheme({ mode = 'auto', now = new Date(), lat = null, lon = null, systemPrefersDark = null } = {}) {
        const normalized = normalizeMode(mode);
        if (normalized === 'light' || normalized === 'dark') {
            return { mode: normalized, resolved: normalized, reason: 'manual' };
        }
        const night = isSolarNight(now, lat, lon);
        if (night !== null) {
            return { mode: 'auto', resolved: night ? 'dark' : 'light', reason: 'solar' };
        }
        if (typeof systemPrefersDark === 'boolean') {
            return { mode: 'auto', resolved: systemPrefersDark ? 'dark' : 'light', reason: 'system' };
        }
        const dt = now instanceof Date ? now : new Date(Number.isFinite(now) ? now : Date.now());
        const hourFloat = dt.getHours() + dt.getMinutes() / 60;
        return { mode: 'auto', resolved: (hourFloat < 6 || hourFloat >= 18.5) ? 'dark' : 'light', reason: 'clock' };
    }

    const api = {
        VALID_MODES: ['auto', 'light', 'dark'],
        normalizeMode,
        solarElevationDeg,
        isSolarNight,
        resolveTheme
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    root.XMapsTheme = api;
})(typeof window !== 'undefined' ? window : globalThis);
