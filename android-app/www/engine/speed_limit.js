(function (root) {
    const MPH_TO_KMH = 1.609344;
    const KMH_TO_MPH = 1 / MPH_TO_KMH;
    const DEFAULT_PREFS = Object.freeze({
        enabled: true,
        audioAlert: true,
        toleranceKmh: 5
    });

    function parseMaxspeed(rawValue) {
        if (typeof rawValue === 'number') {
            if (!Number.isFinite(rawValue) || rawValue <= 0 || rawValue > 200) {
                return { valid: false, reason: 'out_of_range' };
            }
            const rounded = Math.round(rawValue);
            return {
                valid: true,
                valueKmh: rounded,
                displayValue: rounded,
                displayUnit: 'km/h',
                rawValue: String(rawValue)
            };
        }
        if (typeof rawValue !== 'string') {
            return { valid: false, reason: 'missing' };
        }
        const trimmed = rawValue.trim();
        if (!trimmed) {
            return { valid: false, reason: 'missing' };
        }
        if (trimmed.includes('@') || trimmed.includes('(') || trimmed.includes(';')) {
            return { valid: false, reason: 'conditional' };
        }
        const match = /^(\d{1,3}(?:\.\d+)?)\s*(km\/h|kmh|kph|mph)?$/i.exec(trimmed);
        if (!match) {
            return { valid: false, reason: 'non_numeric' };
        }
        const num = Number(match[1]);
        if (!Number.isFinite(num) || num <= 0) {
            return { valid: false, reason: 'out_of_range' };
        }
        const unitRaw = (match[2] || '').toLowerCase();
        if (unitRaw === 'mph') {
            const valueKmh = Math.round(num * MPH_TO_KMH * 100) / 100;
            if (valueKmh > 200) return { valid: false, reason: 'out_of_range' };
            return {
                valid: true,
                valueKmh,
                displayValue: Math.round(num),
                displayUnit: 'mph',
                rawValue: trimmed
            };
        }
        if (num > 200) {
            return { valid: false, reason: 'out_of_range' };
        }
        return {
            valid: true,
            valueKmh: num,
            displayValue: Math.round(num),
            displayUnit: 'km/h',
            rawValue: trimmed
        };
    }

    function parseRoadSpeedMetadata(tags) {
        const src = tags && typeof tags === 'object' ? tags : {};
        const general = parseMaxspeed(src.maxspeed);
        const forward = parseMaxspeed(src['maxspeed:forward']);
        const backward = parseMaxspeed(src['maxspeed:backward']);
        const conditionalPresent = typeof src['maxspeed:conditional'] === 'string' && src['maxspeed:conditional'].trim().length > 0;
        const hasAnyLimit = general.valid || forward.valid || backward.valid;
        return {
            legalLimit: general.valid ? general : null,
            legalForward: forward.valid ? forward : null,
            legalBackward: backward.valid ? backward : null,
            hasConditionalOnly: !hasAnyLimit && (conditionalPresent || general.reason === 'conditional'),
            rawMaxspeed: typeof src.maxspeed === 'string' ? src.maxspeed.trim() : ''
        };
    }

    function resolveSegmentLimit(segment, travelDot = 0) {
        if (!segment || typeof segment !== 'object') return null;
        if (Number.isFinite(travelDot)) {
            if (travelDot >= 0.35 && segment.maxspeed_forward?.valid) {
                return segment.maxspeed_forward;
            }
            if (travelDot <= -0.35 && segment.maxspeed_backward?.valid) {
                return segment.maxspeed_backward;
            }
        }
        if (segment.legal_speed_limit?.valid) {
            return segment.legal_speed_limit;
        }
        if (segment.maxspeed_raw) {
            const parsed = parseMaxspeed(segment.maxspeed_raw);
            return parsed.valid ? parsed : null;
        }
        return null;
    }

    function normalizeSpeedPrefs(raw) {
        const src = raw && typeof raw === 'object' ? raw : {};
        const tol = Number(src.toleranceKmh);
        const allowedTol = [0, 5, 10, 15];
        return {
            enabled: src.enabled !== false,
            audioAlert: src.audioAlert !== false,
            toleranceKmh: allowedTol.includes(tol) ? tol : DEFAULT_PREFS.toleranceKmh
        };
    }

    function resolveActiveTelemetry({ enginePayload, navMode = 'driving', units = 'metric' } = {}) {
        const isPedestrian = navMode === 'walking' || Boolean(enginePayload?.walking);
        const rawSpeedMps = Number.isFinite(enginePayload?.speed) ? Math.max(0, enginePayload.speed) : null;
        const speedKmh = rawSpeedMps !== null ? rawSpeedMps * 3.6 : null;
        const speedConfident = Boolean(
            !isPedestrian &&
            speedKmh !== null &&
            enginePayload?.speed_confident === true &&
            enginePayload?.status === 'active'
        );
        const useMphUnit = units === 'imperial';
        const displaySpeed = speedKmh !== null
            ? Math.round(useMphUnit ? speedKmh * KMH_TO_MPH : speedKmh)
            : 0;
        const displaySpeedUnit = useMphUnit ? 'mph' : 'km/h';

        if (isPedestrian) {
            return {
                isVehicle: false,
                limitStatus: 'pedestrian',
                speedKmh,
                displaySpeed,
                displaySpeedUnit,
                speedConfident: false,
                limitValid: false,
                limitKmh: null,
                limitDisplayValue: '--',
                limitDisplayUnit: displaySpeedUnit,
                roadName: ''
            };
        }

        const legal = enginePayload?.matched_legal_limit;
        const limitValid = Boolean(
            enginePayload?.limit_confident === true &&
            legal &&
            legal.valid &&
            Number.isFinite(legal.valueKmh)
        );
        return {
            isVehicle: true,
            limitStatus: limitValid ? 'available' : 'unavailable',
            speedKmh,
            displaySpeed,
            displaySpeedUnit,
            speedConfident,
            limitValid,
            limitKmh: limitValid ? legal.valueKmh : null,
            limitDisplayValue: limitValid ? String(legal.displayValue) : '--',
            limitDisplayUnit: limitValid ? legal.displayUnit : displaySpeedUnit,
            roadName: limitValid ? (enginePayload?.matched_road_name || '') : ''
        };
    }

    const api = {
        MPH_TO_KMH,
        KMH_TO_MPH,
        DEFAULT_PREFS,
        parseMaxspeed,
        parseRoadSpeedMetadata,
        resolveSegmentLimit,
        normalizeSpeedPrefs,
        resolveActiveTelemetry
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    root.XMapsSpeedLimit = api;
})(typeof window !== 'undefined' ? window : globalThis);
