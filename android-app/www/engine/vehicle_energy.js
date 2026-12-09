(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.XMapsVehicleEnergy = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const FUEL_TYPES = ['petrol', 'diesel', 'cng', 'hybrid', 'electric'];
    const DEFAULT_PRICES = { petrol: 105, diesel: 92, cng: 78, hybrid: 105, electric: 8 };
    const DEFAULT_EFFICIENCY = { petrol: 15, diesel: 18, cng: 22, hybrid: 24, electric: 6 };
    const CURRENCY_SYMBOLS = { INR: '₹', USD: '$', EUR: '€' };

    function clampNum(v, min, max, fb) {
        const n = Number(v);
        if (!Number.isFinite(n)) return fb;
        return Math.min(max, Math.max(min, n));
    }

    function normalizeVehicleProfile(raw) {
        const o = raw && typeof raw === 'object' ? raw : {};
        const ft = String(o.fuelType || 'petrol').toLowerCase();
        const fuelType = FUEL_TYPES.includes(ft) ? ft : 'petrol';
        const cur = String(o.currency || 'INR').toUpperCase();
        const currency = CURRENCY_SYMBOLS[cur] ? cur : 'INR';
        const fuelPricePerUnit = clampNum(o.fuelPricePerUnit, 0, 2000, DEFAULT_PRICES[fuelType]);
        const efficiencyKmPerUnit = clampNum(o.efficiencyKmPerUnit, 0.5, 200, DEFAULT_EFFICIENCY[fuelType]);
        const batteryCapacityKwh = clampNum(o.batteryCapacityKwh, 5, 250, 40);
        const currentSocPct = clampNum(o.currentSocPct, 1, 100, 80);
        const minArrivalSocPct = clampNum(o.minArrivalSocPct, 1, 80, 15);
        const connectorType = ['any', 'ccs2', 'type2', 'chademo'].includes(String(o.connectorType || 'any').toLowerCase())
            ? String(o.connectorType).toLowerCase()
            : 'any';
        return {
            fuelType,
            currency,
            fuelPricePerUnit,
            efficiencyKmPerUnit,
            batteryCapacityKwh,
            currentSocPct,
            minArrivalSocPct,
            connectorType
        };
    }

    function currencySymbol(currency = 'INR') {
        return CURRENCY_SYMBOLS[String(currency || 'INR').toUpperCase()] || '₹';
    }

    function estimateRouteEnergyAndCost(distanceMeters, rawProfile, mode = 'driving') {
        const p = normalizeVehicleProfile(rawProfile);
        if (mode === 'walking' || !Number.isFinite(distanceMeters) || distanceMeters < 0) {
            return { applicable: false, isEstimate: true, currency: p.currency, symbol: currencySymbol(p.currency) };
        }
        const km = distanceMeters / 1000;
        const consumedUnits = km / p.efficiencyKmPerUnit;
        const estimatedCost = Math.round(consumedUnits * p.fuelPricePerUnit * 100) / 100;
        const unitLabel = p.fuelType === 'electric' ? 'kWh' : (p.fuelType === 'cng' ? 'kg' : 'L');

        if (p.fuelType !== 'electric') {
            return {
                applicable: true,
                isEstimate: true,
                fuelType: p.fuelType,
                currency: p.currency,
                symbol: currencySymbol(p.currency),
                consumedUnits: Math.round(consumedUnits * 100) / 100,
                unitLabel,
                estimatedCost
            };
        }

        const usedSocPct = (consumedUnits / p.batteryCapacityKwh) * 100;
        const arrivalSocPct = Math.round((p.currentSocPct - usedSocPct) * 10) / 10;
        const needsChargingStop = arrivalSocPct < p.minArrivalSocPct;
        const maxRangeKm = (Math.max(0, p.currentSocPct - p.minArrivalSocPct) / 100) * p.batteryCapacityKwh * p.efficiencyKmPerUnit;
        return {
            applicable: true,
            isEstimate: true,
            fuelType: 'electric',
            currency: p.currency,
            symbol: currencySymbol(p.currency),
            consumedUnits: Math.round(consumedUnits * 100) / 100,
            unitLabel,
            estimatedCost,
            arrivalSocPct,
            needsChargingStop,
            reachableRangeKm: Math.round(maxRangeKm * 10) / 10,
            uncertaintyNote: 'Range and arrival charge are estimates; speed, elevation, HVAC, and battery temperature affect actual consumption.'
        };
    }

    function parseChargerTags(tags = {}) {
        const connectors = [];
        if (tags['socket:ccs2'] || tags['socket:type2_combo']) connectors.push('ccs2');
        if (tags['socket:type2']) connectors.push('type2');
        if (tags['socket:chademo']) connectors.push('chademo');
        const powerKwRaw = parseFloat(String(tags['socket:ccs2:output'] || tags['socket:type2:output'] || tags.maxpower || tags.output || '').replace(/[^0-9.]/g, ''));
        const powerKw = Number.isFinite(powerKwRaw) && powerKwRaw > 0 ? powerKwRaw : null;
        return {
            connectors,
            powerKw,
            availabilityStatus: 'Unknown (static map data; verify onsite)'
        };
    }

    function haversineMeters(lat1, lon1, lat2, lon2) {
        const R = 6371000;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function planEvChargingStops({ routeCoords = [], origin = null, profile = null, stations = [] } = {}) {
        const p = normalizeVehicleProfile({ ...(profile || {}), fuelType: 'electric' });
        const start = origin || (routeCoords.length ? { lat: routeCoords[0][0], lon: routeCoords[0][1] } : null);
        if (!start) return [];
        const safeReachMeters = Math.max(5000, ((Math.max(5, p.currentSocPct - p.minArrivalSocPct) / 100) * p.batteryCapacityKwh * p.efficiencyKmPerUnit) * 1000);
        const compatible = (stations || []).filter(st => {
            if (!st || !Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return false;
            if (p.connectorType !== 'any' && Array.isArray(st.connectors) && st.connectors.length) {
                return st.connectors.includes(p.connectorType);
            }
            return true;
        });

        const scored = compatible.map(st => {
            const distFromStart = haversineMeters(start.lat, start.lon, st.lat, st.lon);
            let minRouteDist = distFromStart;
            for (let i = 0; i < routeCoords.length; i += Math.max(1, Math.floor(routeCoords.length / 25))) {
                const d = haversineMeters(routeCoords[i][0], routeCoords[i][1], st.lat, st.lon);
                if (d < minRouteDist) minRouteDist = d;
            }
            return {
                ...st,
                distFromStartMeters: Math.round(distFromStart),
                detourMeters: Math.round(minRouteDist),
                withinInitialRange: distFromStart <= safeReachMeters,
                availabilityStatus: st.availabilityStatus || 'Unknown (static map data; verify onsite)'
            };
        }).sort((a, b) => (a.withinInitialRange === b.withinInitialRange ? a.detourMeters - b.detourMeters : (a.withinInitialRange ? -1 : 1)));

        return scored.slice(0, 8);
    }

    return {
        FUEL_TYPES,
        DEFAULT_PRICES,
        DEFAULT_EFFICIENCY,
        normalizeVehicleProfile,
        currencySymbol,
        estimateRouteEnergyAndCost,
        parseChargerTags,
        planEvChargingStops
    };
});
