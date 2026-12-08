class XMapsMapStore {
    constructor(tileLimitBytes = 50 * 1024 * 1024) {
        this.dbName = 'xmaps_storage_v1';
        this.dbVersion = 1;
        this.tileLimitBytes = tileLimitBytes;
        this.corridorLimitBytes = 8 * 1024 * 1024;
        this.db = null;
        this.memoryTileIndex = new Map();
    }

    async open() {
        if (this.db) return this.db;
        if (typeof indexedDB === 'undefined') return null;
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(this.dbName, this.dbVersion);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('tiles')) {
                    const tileStore = db.createObjectStore('tiles', { keyPath: 'key' });
                    tileStore.createIndex('lastAccess', 'lastAccess', { unique: false });
                }
                if (!db.objectStoreNames.contains('regions')) {
                    db.createObjectStore('regions', { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains('routes')) {
                    db.createObjectStore('routes', { keyPath: 'key' });
                }
                if (!db.objectStoreNames.contains('corridors')) {
                    db.createObjectStore('corridors', { keyPath: 'key' });
                }
            };
            req.onsuccess = () => {
                this.db = req.result;
                resolve(this.db);
            };
            req.onerror = () => reject(req.error);
        });
    }

    async _tx(storeName, mode, fn) {
        const db = await this.open();
        if (!db) return null;
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            const req = fn(store);
            if (!req) {
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => reject(tx.error);
                return;
            }
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async getTile(key) {
        try {
            const record = await this._tx('tiles', 'readonly', s => s.get(key));
            if (record && record.blob) {
                record.lastAccess = Date.now();
                this._tx('tiles', 'readwrite', s => s.put(record)).catch(() => {});
                return record.blob;
            }
        } catch (e) {
        }
        return null;
    }

    async putTile(key, blob) {
        if (!blob || !blob.size) return;
        try {
            const stats = await this.getCacheUsage();
            if (stats.tileBytes + blob.size > this.tileLimitBytes) {
                await this._evictOldestTiles(Math.max(blob.size, Math.floor(this.tileLimitBytes * 0.2)));
            }
            await this._tx('tiles', 'readwrite', s => s.put({
                key,
                blob,
                bytes: blob.size,
                lastAccess: Date.now()
            }));
        } catch (e) {
        }
    }

    async _evictOldestTiles(bytesToFree) {
        const db = await this.open();
        if (!db) return;
        return new Promise((resolve) => {
            const tx = db.transaction('tiles', 'readwrite');
            const index = tx.objectStore('tiles').index('lastAccess');
            let freed = 0;
            index.openCursor().onsuccess = (e) => {
                const cursor = e.target.result;
                if (!cursor || freed >= bytesToFree) {
                    resolve(freed);
                    return;
                }
                const rec = cursor.value;
                freed += rec.bytes || 0;
                cursor.delete();
                cursor.continue();
            };
            tx.onerror = () => resolve(freed);
        });
    }

    async getCacheUsage() {
        const db = await this.open();
        if (!db) return { tileBytes: 0, tileCount: 0, regionBytes: 0, regionCount: 0 };
        return new Promise((resolve) => {
            const tx = db.transaction(['tiles', 'regions'], 'readonly');
            let tileBytes = 0, tileCount = 0, regionBytes = 0, regionCount = 0;
            tx.objectStore('tiles').openCursor().onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    tileBytes += cursor.value.bytes || 0;
                    tileCount += 1;
                    cursor.continue();
                }
            };
            tx.objectStore('regions').openCursor().onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    regionBytes += cursor.value.sizeBytes || 0;
                    regionCount += 1;
                    cursor.continue();
                }
            };
            tx.oncomplete = () => resolve({ tileBytes, tileCount, regionBytes, regionCount });
            tx.onerror = () => resolve({ tileBytes, tileCount, regionBytes, regionCount });
        });
    }

    async clearTileCache() {
        await this._tx('tiles', 'readwrite', s => s.clear());
    }

    async listRegions() {
        try {
            const all = await this._tx('regions', 'readonly', s => s.getAll());
            return (all || []).sort((a, b) => new Date(b.downloadedAt) - new Date(a.downloadedAt));
        } catch (e) {
            return [];
        }
    }

    estimateRegionSizeBytes(radiusMeters) {
        if (radiusMeters <= 600) return 450 * 1024;
        if (radiusMeters <= 1200) return 1500 * 1024;
        return 4800 * 1024;
    }

    async downloadRegion({ id, name, lat, lon, radiusMeters = 1000, onProgress, signal }) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            throw new Error('Choose a valid geographic center.');
        }

        const nativePlugin = typeof window !== 'undefined' && window.Capacitor?.Plugins?.XMapsNative;
        if (nativePlugin) {
            try {
                const storage = await nativePlugin.getStorageStats();
                const needed = this.estimateRegionSizeBytes(radiusMeters) + 20 * 1024 * 1024;
                if (storage && Number.isFinite(storage.freeBytes) && storage.freeBytes > 0 && storage.freeBytes < needed) {
                    throw new Error('Insufficient device storage available for this map region.');
                }
            } catch (err) {
                if (err.message && err.message.includes('Insufficient')) throw err;
            }
        }

        const existing = await this.listRegions();
        const duplicate = existing.find((r) => {
            if (id && r.id === id) return true;
            if (!r.origin) return false;
            const dLat = (r.origin.lat - lat) * 111320;
            const dLon = (r.origin.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180);
            return Math.hypot(dLat, dLon) < Math.min(r.radiusMeters || 1000, radiusMeters) * 0.35 && Math.abs((r.radiusMeters || 1000) - radiusMeters) < 250;
        });

        const scale = 6371000 * Math.PI / 180;
        const dlat = radiusMeters / scale;
        const dlon = dlat / Math.max(0.2, Math.cos(lat * Math.PI / 180));
        const bounds = [lat - dlat, lon - dlon, lat + dlat, lon + dlon];

        if (onProgress) onProgress(15, 'Requesting OpenStreetMap road data...');
        const query = `[out:json][timeout:30];(way["highway"]["area"!="yes"](${bounds.join(',')});node["amenity"~"fuel|hospital|pharmacy|atm|parking|restaurant|cafe"](${bounds.join(',')});node["charging_station"](${bounds.join(',')}););out geom;`;

        const resp = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            body: new URLSearchParams({ data: query }),
            signal
        });
        if (!resp.ok) {
            throw new Error(`Map server error (${resp.status}). Check connection and retry.`);
        }

        if (onProgress) onProgress(55, 'Parsing road network & intersections...');
        const result = await resp.json();
        if (result.remark) {
            throw new Error('Map server returned partial data. Try a smaller area.');
        }

        const roads = (result.elements || [])
            .filter(el => el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2)
            .map(way => {
                const tags = way.tags || {};
                const slApi = typeof globalThis !== 'undefined' ? (globalThis.XMapsSpeedLimit || globalThis.window?.XMapsSpeedLimit) : null;
                const speedMeta = slApi
                    ? slApi.parseRoadSpeedMetadata(tags)
                    : { legalLimit: null, legalForward: null, legalBackward: null, hasConditionalOnly: false, rawMaxspeed: tags.maxspeed || '' };
                const routingKmh = speedMeta.legalLimit?.valueKmh
                    || speedMeta.legalForward?.valueKmh
                    || speedMeta.legalBackward?.valueKmh
                    || (Number.isFinite(parseFloat(tags.maxspeed)) ? parseFloat(tags.maxspeed) : 50.0);
                return {
                    id: String(way.id),
                    name: tags.name || tags.highway || 'Road',
                    highway: tags.highway || '',
                    access: tags.access || '',
                    foot: tags.foot || '',
                    motor_vehicle: tags.motor_vehicle || '',
                    vehicle: tags.vehicle || '',
                    junction: tags.junction || '',
                    toll: tags.toll || '',
                    route: tags.route || '',
                    ferry: tags.route === 'ferry' || tags.highway === 'ferry',
                    maxspeed_raw: speedMeta.rawMaxspeed,
                    legal_speed_limit: speedMeta.legalLimit,
                    maxspeed_forward: speedMeta.legalForward,
                    maxspeed_backward: speedMeta.legalBackward,
                    maxspeed_conditional_only: speedMeta.hasConditionalOnly,
                    maxspeed_conditional_present: Boolean(speedMeta.hasConditional),
                    speed_limit: routingKmh,
                    one_way: tags.oneway === '-1' ? -1 : (tags.oneway === 'yes' || tags.junction === 'roundabout'),
                    points: way.geometry.map(pt => [
                        (pt.lon - lon) * scale * Math.cos(lat * Math.PI / 180),
                        (pt.lat - lat) * scale
                    ])
                };
            });

        if (!roads.length) {
            throw new Error('No roads found in the selected area. Pan to a town or highway corridor.');
        }

        const categoryMap = {
            fuel: 'fuel', gas_station: 'fuel',
            hospital: 'hospital', clinic: 'hospital',
            pharmacy: 'pharmacy',
            atm: 'atm', bank: 'atm',
            parking: 'parking',
            restaurant: 'restaurant', cafe: 'restaurant', fast_food: 'restaurant',
            charging_station: 'charging_station'
        };

        const pois = (result.elements || [])
            .filter(el => el.type === 'node' && (el.tags?.amenity || el.tags?.charging_station))
            .map(node => {
                const raw = node.tags?.amenity || 'charging_station';
                const cat = categoryMap[raw] || 'landmark';
                return {
                    id: String(node.id),
                    name: node.tags?.name || (cat.charAt(0).toUpperCase() + cat.slice(1).replace('_', ' ')),
                    category: cat,
                    lat: node.lat,
                    lon: node.lon,
                    source: 'osm'
                };
            });

        if (onProgress) onProgress(85, 'Verifying integrity & saving offline package...');
        const regionData = {
            origin: { lat, lon },
            bounds,
            downloaded_at: new Date().toISOString(),
            roads,
            pois
        };
        const jsonStr = JSON.stringify(regionData);
        const sizeBytes = new Blob([jsonStr]).size;
        const regionRecord = {
            id: duplicate ? duplicate.id : (id || `reg_${Date.now()}`),
            name: name || `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
            origin: { lat, lon },
            radiusMeters,
            bbox: bounds,
            downloadedAt: regionData.downloaded_at,
            sizeBytes,
            roadCount: roads.length,
            poiCount: pois.length,
            data: regionData
        };

        await this._tx('regions', 'readwrite', s => s.put(regionRecord));
        if (onProgress) onProgress(100, 'Offline region saved');
        return regionRecord;
    }

    async deleteRegion(id) {
        await this._tx('regions', 'readwrite', s => s.delete(id));
    }

    async getRegion(id) {
        return this._tx('regions', 'readonly', s => s.get(id));
    }

    async saveActiveRoute(routeBundle) {
        if (!routeBundle) return;
        await this._tx('routes', 'readwrite', s => s.put({ key: 'active_route', ...routeBundle, savedAt: Date.now() }));
    }

    async getActiveRoute() {
        try {
            return await this._tx('routes', 'readonly', s => s.get('active_route'));
        } catch (e) {
            return null;
        }
    }

    async saveNavigation(key, bundle) {
        await this._tx('routes', 'readwrite', s => s.put({ key, nav: bundle, savedAt: Date.now() }));
    }

    async getNavigation(key) {
        try {
            const record = await this._tx('routes', 'readonly', s => s.get(key));
            return record ? record.nav : null;
        } catch (e) {
            return null;
        }
    }

    async clearNavigation(key) {
        await this._tx('routes', 'readwrite', s => s.delete(key)).catch(() => {});
    }

    async putCorridor(key, data) {
        const bytes = new Blob([JSON.stringify(data)]).size;
        const existing = await this._tx('corridors', 'readonly', s => s.getAll());
        const others = (existing || []).filter(r => r.key !== key);
        let used = others.reduce((sum, r) => sum + (r.bytes || 0), 0);
        others.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
        const evicted = [];
        while (others.length && used + bytes > this.corridorLimitBytes) {
            const oldest = others.shift();
            used -= oldest.bytes || 0;
            evicted.push(oldest.key);
        }
        if (used + bytes > this.corridorLimitBytes) return false;
        for (const k of evicted) await this._tx('corridors', 'readwrite', s => s.delete(k));
        await this._tx('corridors', 'readwrite', s => s.put({ key, bytes, data, savedAt: Date.now() }));
        return true;
    }

    async releaseCorridors(keepKey) {
        const all = await this._tx('corridors', 'readonly', s => s.getAll()).catch(() => []);
        for (const record of all || []) {
            if (record.key !== keepKey) await this._tx('corridors', 'readwrite', s => s.delete(record.key));
        }
    }

    async clearActiveRoute() {
        await this._tx('routes', 'readwrite', s => s.delete('active_route')).catch(() => {});
    }

    _coordKey(lat, lon) {
        return `${Number(lat).toFixed(5)},${Number(lon).toFixed(5)}`;
    }

    _normalizePlace(place, defaultCategory = 'saved') {
        if (!place || typeof place !== 'object') return null;
        const validCoordinate = value => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
        if (!validCoordinate(place.lat) || !validCoordinate(place.lon)) return null;
        const lat = Number(place.lat);
        const lon = Number(place.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
            return null;
        }
        const key = this._coordKey(lat, lon);
        const rawCat = typeof place.category === 'string' ? place.category.trim().toLowerCase() : '';
        const allowedCats = new Set(['home', 'work', 'favourite', 'saved']);
        const category = allowedCats.has(rawCat) ? rawCat : (allowedCats.has(defaultCategory) ? defaultCategory : 'saved');
        const rawName = typeof place.name === 'string' ? place.name.trim().slice(0, 80) : '';
        const address = typeof place.address === 'string' ? place.address.trim().slice(0, 160) : '';
        const now = Date.now();
        return {
            id: typeof place.id === 'string' && place.id.trim() ? place.id.trim() : key,
            key,
            name: rawName || key,
            address,
            category,
            isFavourite: Boolean(place.isFavourite || category === 'favourite'),
            lat,
            lon,
            savedAt: Number.isFinite(place.savedAt) ? place.savedAt : now,
            updatedAt: Number.isFinite(place.updatedAt) ? place.updatedAt : now
        };
    }

    _writeSavedPlaces(list) {
        if (typeof localStorage === 'undefined') return;
        const anchors = list.filter(p => p.id === 'home' || p.id === 'work');
        const others = list.filter(p => p.id !== 'home' && p.id !== 'work');
        localStorage.setItem('xmaps_saved_places', JSON.stringify([...anchors, ...others.slice(0, Math.max(0, 50 - anchors.length))]));
    }

    getSavedPlaces() {
        try {
            if (typeof localStorage === 'undefined') return [];
            const raw = JSON.parse(localStorage.getItem('xmaps_saved_places') || '[]');
            if (!Array.isArray(raw)) return [];
            const seen = new Set();
            const seenIds = new Set();
            const clean = [];
            for (const entry of raw) {
                const item = this._normalizePlace(entry);
                if (!item || seenIds.has(item.id)) continue;
                const anchor = item.id === 'home' || item.id === 'work';
                if (!anchor && seen.has(item.key)) continue;
                seen.add(item.key);
                seenIds.add(item.id);
                clean.push(item);
                if (clean.length >= 50) break;
            }
            return clean;
        } catch {
            return [];
        }
    }

    findSavedPlace(latOrId, lon) {
        const places = this.getSavedPlaces();
        if (typeof lon === 'number' && Number.isFinite(latOrId) && Number.isFinite(lon)) {
            const key = this._coordKey(latOrId, lon);
            return places.find(p => p.key === key) || null;
        }
        const needle = typeof latOrId === 'string' ? latOrId.trim() : '';
        return places.find(p => p.id === needle || p.key === needle) || null;
    }

    savePlace(place, options = {}) {
        const category = ['home', 'work', 'favourite', 'saved'].includes(options.category) ? options.category : undefined;
        const normalized = this._normalizePlace(place, category || 'saved');
        if (normalized && category) normalized.category = category;
        if (normalized) normalized.isFavourite = options.isFavourite !== undefined ? Boolean(options.isFavourite) : (normalized.isFavourite || normalized.category === 'favourite');
        if (!normalized) {
            throw new Error('Choose a valid location to save.');
        }
        const list = this.getSavedPlaces();
        const idx = list.findIndex(p => p.key === normalized.key || p.id === normalized.id);
        const now = Date.now();
        if (idx >= 0) {
            const existing = list[idx];
            const anchorRole = existing.id === 'home' || existing.id === 'work' ? existing.id : null;
            const preservedCategory = anchorRole || category || normalized.category;
            const updated = {
                ...existing,
                ...normalized,
                id: existing.id,
                category: preservedCategory,
                isFavourite: options.isFavourite !== undefined ? Boolean(options.isFavourite) : (existing.isFavourite || normalized.isFavourite),
                savedAt: existing.savedAt,
                updatedAt: now
            };
            list.splice(idx, 1);
            list.unshift(updated);
            this._writeSavedPlaces(list);
            if (anchorRole) this._writeAnchorRaw(anchorRole, updated);
            return { place: updated, created: false };
        }
        normalized.savedAt = now;
        normalized.updatedAt = now;
        list.unshift(normalized);
        this._writeSavedPlaces(list);
        return { place: normalized, created: true };
    }

    renameSavedPlace(idOrKey, newName, category) {
        const trimmed = typeof newName === 'string' ? newName.trim().slice(0, 80) : '';
        if (!trimmed) return null;
        const list = this.getSavedPlaces();
        const needle = typeof idOrKey === 'string' ? idOrKey.trim() : '';
        const idx = list.findIndex(p => p.id === needle || p.key === needle);
        if (idx < 0) return null;
        const nextName = trimmed;
        const allowed = new Set(['home', 'work', 'favourite', 'saved']);
        const prev = list[idx];
        const anchorRole = prev.id === 'home' || prev.id === 'work' ? prev.id : null;
        const nextCategory = anchorRole || (typeof category === 'string' && allowed.has(category) ? category : prev.category);
        list[idx] = {
            ...prev,
            name: nextName,
            category: nextCategory,
            isFavourite: category === 'favourite' || nextCategory === 'favourite' ? true : prev.isFavourite,
            updatedAt: Date.now()
        };
        this._writeSavedPlaces(list);
        if (list[idx].id === 'home' || list[idx].id === 'work') {
            this._writeAnchorRaw(list[idx].id, list[idx]);
        }
        return list[idx];
    }

    deleteSavedPlace(idOrKey) {
        const list = this.getSavedPlaces();
        const needle = typeof idOrKey === 'string' ? idOrKey.trim() : '';
        const removed = list.filter(p => p.id === needle || p.key === needle);
        const next = list.filter(p => p.id !== needle && p.key !== needle);
        if (next.length === list.length) return false;
        this._writeSavedPlaces(next);
        for (const item of removed) {
            if (item.id === 'home' || item.id === 'work') {
                this._clearAnchorRaw(item.id);
            }
        }
        return true;
    }

    toggleSavedPlace(place) {
        const normalized = this._normalizePlace(place);
        if (!normalized) return false;
        const list = this.getSavedPlaces();
        const idx = list.findIndex(p => p.key === normalized.key || p.id === normalized.id);
        if (idx >= 0) {
            this.deleteSavedPlace(list[idx].key);
            return false;
        }
        this.savePlace(normalized);
        return true;
    }

    isPlaceSaved(lat, lon) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
        const key = this._coordKey(lat, lon);
        return this.getSavedPlaces().some(p => p.key === key);
    }

    _anchorStorageKey(role) {
        if (role !== 'home' && role !== 'work') {
            throw new Error('Invalid shortcut role.');
        }
        return role === 'home' ? 'xmaps_home_place' : 'xmaps_work_place';
    }

    _writeAnchorRaw(role, place) {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(this._anchorStorageKey(role), JSON.stringify(place));
    }

    _clearAnchorRaw(role) {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem(this._anchorStorageKey(role));
    }

    getAnchorPlace(role) {
        try {
            if (typeof localStorage === 'undefined') return null;
            const raw = JSON.parse(localStorage.getItem(this._anchorStorageKey(role)) || 'null');
            const normalized = this._normalizePlace(raw, role);
            if (!normalized) return null;
            return {
                ...normalized,
                id: role,
                category: role
            };
        } catch {
            return null;
        }
    }

    setAnchorPlace(role, place) {
        const keyName = this._anchorStorageKey(role);
        const defaultTitle = role === 'home' ? 'Home' : 'Work';
        const basePlace = place && typeof place === 'object'
            ? { ...place, id: role, category: role, name: (typeof place.name === 'string' && place.name.trim()) ? place.name : defaultTitle }
            : null;
        const normalized = this._normalizePlace(basePlace, role);
        if (!normalized) {
            throw new Error(`Choose a valid location for ${defaultTitle}.`);
        }
        const anchor = {
            ...normalized,
            id: role,
            category: role,
            updatedAt: Date.now()
        };
        const otherRole = role === 'home' ? 'work' : 'home';
        const prevList = this.getSavedPlaces();
        const prevAtKey = prevList.find(p => p.key === anchor.key && p.id !== otherRole);
        if (prevAtKey && prevAtKey.isFavourite) {
            anchor.isFavourite = true;
        }
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(keyName, JSON.stringify(anchor));
        }
        const existingList = prevList.filter(p => p.id !== role && p.category !== role && (p.key !== anchor.key || p.id === otherRole));
        existingList.unshift(anchor);
        this._writeSavedPlaces(existingList);
        return anchor;
    }

    removeAnchorPlace(role) {
        const keyName = this._anchorStorageKey(role);
        const hadStored = typeof localStorage !== 'undefined' && localStorage.getItem(keyName) !== null;
        this._clearAnchorRaw(role);
        const list = this.getSavedPlaces();
        const next = list.filter(p => p.id !== role && p.category !== role);
        if (next.length !== list.length) {
            this._writeSavedPlaces(next);
            return true;
        }
        return hadStored;
    }

    getHome() { return this.getAnchorPlace('home'); }
    setHome(place) { return this.setAnchorPlace('home', place); }
    removeHome() { return this.removeAnchorPlace('home'); }
    getWork() { return this.getAnchorPlace('work'); }
    setWork(place) { return this.setAnchorPlace('work', place); }
    removeWork() { return this.removeAnchorPlace('work'); }

    getRecentSearches() {
        try {
            if (typeof localStorage === 'undefined') return [];
            const raw = JSON.parse(localStorage.getItem('xmaps_recent_searches') || '[]');
            if (!Array.isArray(raw)) return [];
            const seen = new Set();
            const clean = [];
            for (const entry of raw) {
                const item = this._normalizePlace(entry);
                if (!item || seen.has(item.key)) continue;
                seen.add(item.key);
                clean.push({
                    ...item,
                    timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : item.updatedAt
                });
                if (clean.length >= 15) break;
            }
            return clean;
        } catch {
            return [];
        }
    }

    addRecentSearch(item) {
        const normalized = this._normalizePlace(item);
        if (!normalized || typeof localStorage === 'undefined') return null;
        const entry = {
            ...normalized,
            timestamp: Date.now()
        };
        const list = this.getRecentSearches().filter(r => r.key !== entry.key);
        list.unshift(entry);
        localStorage.setItem('xmaps_recent_searches', JSON.stringify(list.slice(0, 15)));
        return entry;
    }

    deleteRecentSearch(idOrKey) {
        if (typeof localStorage === 'undefined') return false;
        const needle = typeof idOrKey === 'string' ? idOrKey.trim() : '';
        const list = this.getRecentSearches();
        const next = list.filter(r => r.id !== needle && r.key !== needle && r.name !== needle);
        if (next.length === list.length) return false;
        localStorage.setItem('xmaps_recent_searches', JSON.stringify(next));
        return true;
    }

    clearRecentSearches() {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem('xmaps_recent_searches');
    }

    getFavouritePlaces() {
        return this.getSavedPlaces().filter(p => p.isFavourite || p.category === 'favourite');
    }

    isPlaceFavourite(latOrId, lon) {
        const found = this.findSavedPlace(latOrId, lon);
        return Boolean(found && (found.isFavourite || found.category === 'favourite'));
    }

    toggleFavouritePlace(place) {
        const normalized = this._normalizePlace(place);
        if (!normalized) return false;
        const list = this.getSavedPlaces();
        const idx = list.findIndex(p => p.key === normalized.key || p.id === normalized.id);
        if (idx < 0) {
            this.savePlace(normalized, { category: 'favourite', isFavourite: true });
            return true;
        }
        const existing = list[idx];
        const nextFav = !(existing.isFavourite || existing.category === 'favourite');
        const anchorRole = existing.id === 'home' || existing.id === 'work' ? existing.id : null;
        const nextCategory = anchorRole || (nextFav ? 'favourite' : 'saved');
        list[idx] = {
            ...existing,
            category: nextCategory,
            isFavourite: nextFav,
            updatedAt: Date.now()
        };
        this._writeSavedPlaces(list);
        if (anchorRole) this._writeAnchorRaw(anchorRole, list[idx]);
        return nextFav;
    }

    getRecentDestinations() {
        try {
            if (typeof localStorage === 'undefined') return [];
            const raw = JSON.parse(localStorage.getItem('xmaps_recent_destinations') || '[]');
            if (!Array.isArray(raw)) return [];
            const seen = new Set();
            const clean = [];
            for (const entry of raw) {
                const item = this._normalizePlace(entry);
                if (!item || seen.has(item.key)) continue;
                seen.add(item.key);
                clean.push({
                    ...item,
                    timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : item.updatedAt
                });
                if (clean.length >= 20) break;
            }
            return clean;
        } catch {
            return [];
        }
    }

    recordRecentDestination(place) {
        const normalized = this._normalizePlace(place);
        if (!normalized || typeof localStorage === 'undefined') return null;
        const entry = {
            ...normalized,
            timestamp: Date.now()
        };
        const list = this.getRecentDestinations().filter(r => r.key !== entry.key);
        list.unshift(entry);
        localStorage.setItem('xmaps_recent_destinations', JSON.stringify(list.slice(0, 20)));
        return entry;
    }

    deleteRecentDestination(idOrKey) {
        if (typeof localStorage === 'undefined') return false;
        const needle = typeof idOrKey === 'string' ? idOrKey.trim() : '';
        const list = this.getRecentDestinations();
        const next = list.filter(r => r.id !== needle && r.key !== needle);
        if (next.length === list.length) return false;
        localStorage.setItem('xmaps_recent_destinations', JSON.stringify(next));
        return true;
    }

    clearRecentDestinations() {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem('xmaps_recent_destinations');
    }

    _normalizeStop(stop, idx = 0) {
        const normalized = this._normalizePlace(stop, 'saved');
        if (!normalized) return null;
        const rawId = typeof stop.stopId === 'string' && stop.stopId.trim()
            ? stop.stopId.trim()
            : `stop_${normalized.key}_${idx}`;
        return {
            stopId: rawId,
            id: normalized.id,
            key: normalized.key,
            name: normalized.name,
            address: normalized.address,
            lat: normalized.lat,
            lon: normalized.lon,
            status: stop.status === 'completed' || stop.status === 'skipped' ? stop.status : 'pending'
        };
    }

    normalizeStopList(stops, limit = 8) {
        if (!Array.isArray(stops)) return [];
        const clean = [];
        for (let i = 0; i < stops.length && clean.length < limit; i++) {
            const item = this._normalizeStop(stops[i], i);
            if (item) clean.push(item);
        }
        return clean;
    }

    getStopsDraft() {
        try {
            if (typeof localStorage === 'undefined') return { stops: [], optimizeStops: false };
            const raw = JSON.parse(localStorage.getItem('xmaps_multistop_draft') || 'null');
            if (!raw || typeof raw !== 'object') return { stops: [], optimizeStops: false };
            return {
                stops: this.normalizeStopList(raw.stops),
                optimizeStops: Boolean(raw.optimizeStops)
            };
        } catch {
            return { stops: [], optimizeStops: false };
        }
    }

    saveStopsDraft(stops, optimizeStops = false) {
        const clean = this.normalizeStopList(stops);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('xmaps_multistop_draft', JSON.stringify({
                stops: clean,
                optimizeStops: Boolean(optimizeStops),
                updatedAt: Date.now()
            }));
        }
        return clean;
    }

    clearStopsDraft() {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem('xmaps_multistop_draft');
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = XMapsMapStore;
} else if (typeof window !== 'undefined') {
    window.XMapsMapStore = XMapsMapStore;
}
