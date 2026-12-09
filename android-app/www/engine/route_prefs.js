(function (root) {
    const PREF_STORAGE_KEY = 'xmaps_prefs';
    const DEFAULTS = Object.freeze({
        preference: 'fastest',
        avoidTolls: false,
        avoidHighways: false,
        avoidFerries: false,
        avoidMode: 'strict'
    });

    function normalize(raw) {
        const src = raw && typeof raw === 'object' ? raw : {};
        return {
            preference: src.preference === 'shortest' ? 'shortest' : 'fastest',
            avoidTolls: Boolean(src.avoidTolls),
            avoidHighways: Boolean(src.avoidHighways),
            avoidFerries: Boolean(src.avoidFerries),
            avoidMode: src.avoidMode === 'penalty' ? 'penalty' : 'strict'
        };
    }

    function hasAvoidance(prefs) {
        const p = normalize(prefs);
        return p.avoidTolls || p.avoidHighways || p.avoidFerries;
    }

    function load(storage) {
        try {
            const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
            if (!store) return normalize(DEFAULTS);
            const raw = JSON.parse(store.getItem(PREF_STORAGE_KEY) || '{}');
            return normalize(raw.routePrefs || raw);
        } catch (e) {
            return normalize(DEFAULTS);
        }
    }

    function save(prefs, storage) {
        const clean = normalize(prefs);
        try {
            const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
            if (!store) return clean;
            const raw = JSON.parse(store.getItem(PREF_STORAGE_KEY) || '{}');
            raw.routePrefs = clean;
            store.setItem(PREF_STORAGE_KEY, JSON.stringify(raw));
        } catch (e) {
        }
        return clean;
    }

    function describeSummary(prefs) {
        const p = normalize(prefs);
        const parts = [p.preference === 'shortest' ? 'Shortest' : 'Fastest'];
        const avoids = [];
        if (p.avoidTolls) avoids.push('tolls');
        if (p.avoidHighways) avoids.push('highways');
        if (p.avoidFerries) avoids.push('ferries');
        if (avoids.length) {
            parts.push(`${p.avoidMode === 'penalty' ? 'prefer no' : 'avoid'} ${avoids.join(', ')}`);
        }
        return parts.join(' · ');
    }

    const api = {
        DEFAULTS,
        normalize,
        hasAvoidance,
        load,
        save,
        describeSummary
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    root.XMapsRoutePrefs = api;
})(typeof window !== 'undefined' ? window : globalThis);
