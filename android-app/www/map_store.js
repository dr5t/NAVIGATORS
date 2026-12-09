const REGION_SCHEMA_VERSION = 2;
const DEFAULT_OFFLINE_QUOTA_BYTES = 250 * 1024 * 1024;
const MIN_OFFLINE_QUOTA_BYTES = 32 * 1024 * 1024;
const MAX_OFFLINE_QUOTA_BYTES = 2048 * 1024 * 1024;
const XMAPS_PREFS_KEY = 'xmaps_prefs';

class XMapsMapStore {
    constructor(tileLimitBytes = 50 * 1024 * 1024, totalQuotaBytes = null) {
        this.dbName = 'xmaps_storage_v1';
        this.dbVersion = 2;
        this.baseTileLimitBytes = tileLimitBytes;
        this.tileLimitBytes = tileLimitBytes;
        this.corridorLimitBytes = 8 * 1024 * 1024;
        this.defaultTotalQuotaBytes = Number.isFinite(totalQuotaBytes)
            ? Math.max(MIN_OFFLINE_QUOTA_BYTES, Math.min(MAX_OFFLINE_QUOTA_BYTES, Math.round(totalQuotaBytes)))
            : DEFAULT_OFFLINE_QUOTA_BYTES;
        this.db = null;
        this.memoryTileIndex = new Map();
        this.activeDownloads = new Map();
        this.protectedRegionIds = new Set();
    }

    setProtectedRegions(ids = []) {
        this.protectedRegionIds = new Set(Array.isArray(ids) ? ids.filter(Boolean) : []);
    }

    isRegionProtected(id) {
        return this.protectedRegionIds.has(id);
    }

    _readPrefs() {
        try {
            if (typeof localStorage === 'undefined') return {};
            const raw = localStorage.getItem(XMAPS_PREFS_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (e) {
            return {};
        }
    }

    _writePrefs(patch) {
        try {
            if (typeof localStorage === 'undefined') return;
            const next = { ...this._readPrefs(), ...patch };
            localStorage.setItem(XMAPS_PREFS_KEY, JSON.stringify(next));
        } catch (e) {
        }
    }

    _clampQuotaBytes(bytes) {
        const n = Number(bytes);
        if (!Number.isFinite(n) || n <= 0) return this.defaultTotalQuotaBytes;
        return Math.max(MIN_OFFLINE_QUOTA_BYTES, Math.min(MAX_OFFLINE_QUOTA_BYTES, Math.round(n)));
    }

    getTotalQuotaBytes() {
        const prefs = this._readPrefs();
        if (Number.isFinite(Number(prefs.offlineQuotaBytes)) && Number(prefs.offlineQuotaBytes) > 0) {
            return this._clampQuotaBytes(prefs.offlineQuotaBytes);
        }
        return this.defaultTotalQuotaBytes;
    }

    async setTotalQuotaBytes(bytes) {
        const clamped = this._clampQuotaBytes(bytes);
        this.defaultTotalQuotaBytes = clamped;
        this.tileLimitBytes = Math.min(this.baseTileLimitBytes, Math.max(4 * 1024 * 1024, Math.floor(clamped * 0.4)));
        this._writePrefs({ offlineQuotaBytes: clamped });
        const usage = await this.getCacheUsage();
        if (usage.totalBytes > clamped && usage.tileBytes > 0) {
            await this._evictOldestTiles(Math.min(usage.tileBytes, usage.totalBytes - clamped)).catch(() => {});
        }
        return clamped;
    }

    _measureJsonBytes(obj) {
        try {
            const str = JSON.stringify(obj);
            if (typeof Blob !== 'undefined') return new Blob([str]).size;
            if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
            return str.length;
        } catch (e) {
            return 0;
        }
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
                if (!db.objectStoreNames.contains('trips')) {
                    db.createObjectStore('trips', { keyPath: 'id' });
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
        const totalQuotaBytes = this.getTotalQuotaBytes();
        const empty = {
            tileBytes: 0,
            tileCount: 0,
            regionBytes: 0,
            regionCount: 0,
            readyRegionCount: 0,
            corridorBytes: 0,
            corridorCount: 0,
            routeBytes: 0,
            routeCount: 0,
            tripBytes: 0,
            tripCount: 0,
            totalBytes: 0,
            totalQuotaBytes,
            remainingQuotaBytes: totalQuotaBytes,
            quotaRatio: 0
        };
        const db = await this.open();
        if (!db) return empty;
        const storeNames = ['tiles', 'regions', 'corridors', 'routes', 'trips'].filter(
            name => !db.objectStoreNames?.contains || db.objectStoreNames.contains(name)
        );
        if (!storeNames.length) return empty;
        return new Promise((resolve) => {
            const tx = db.transaction(storeNames, 'readonly');
            let tileBytes = 0, tileCount = 0;
            let regionBytes = 0, regionCount = 0, readyRegionCount = 0;
            let corridorBytes = 0, corridorCount = 0;
            let routeBytes = 0, routeCount = 0;
            let tripBytes = 0, tripCount = 0;
            const self = this;

            if (storeNames.includes('tiles')) {
                tx.objectStore('tiles').openCursor().onsuccess = (e) => {
                    const cursor = e.target.result;
                    if (cursor) {
                        tileBytes += cursor.value.bytes || 0;
                        tileCount += 1;
                        cursor.continue();
                    }
                };
            }
            if (storeNames.includes('regions')) {
                tx.objectStore('regions').openCursor().onsuccess = (e) => {
                    const cursor = e.target.result;
                    if (cursor) {
                        const val = cursor.value || {};
                        regionBytes += val.sizeBytes || 0;
                        regionCount += 1;
                        if (!val.status || val.status === 'ready') readyRegionCount += 1;
                        cursor.continue();
                    }
                };
            }
            if (storeNames.includes('corridors')) {
                tx.objectStore('corridors').openCursor().onsuccess = (e) => {
                    const cursor = e.target.result;
                    if (cursor) {
                        const val = cursor.value || {};
                        corridorBytes += Number.isFinite(val.bytes) ? val.bytes : self._measureJsonBytes(val);
                        corridorCount += 1;
                        cursor.continue();
                    }
                };
            }
            if (storeNames.includes('routes')) {
                tx.objectStore('routes').openCursor().onsuccess = (e) => {
                    const cursor = e.target.result;
                    if (cursor) {
                        const val = cursor.value || {};
                        routeBytes += Number.isFinite(val.bytes) ? val.bytes : self._measureJsonBytes(val);
                        routeCount += 1;
                        cursor.continue();
                    }
                };
            }
            if (storeNames.includes('trips')) {
                tx.objectStore('trips').openCursor().onsuccess = (e) => {
                    const cursor = e.target.result;
                    if (cursor) {
                        const val = cursor.value || {};
                        tripBytes += Number.isFinite(val.bytes) ? val.bytes : self._measureJsonBytes(val);
                        tripCount += 1;
                        cursor.continue();
                    }
                };
            }
            const finish = () => {
                const totalBytes = tileBytes + regionBytes + corridorBytes + routeBytes + tripBytes;
                const remainingQuotaBytes = Math.max(0, totalQuotaBytes - totalBytes);
                resolve({
                    tileBytes,
                    tileCount,
                    regionBytes,
                    regionCount,
                    readyRegionCount,
                    corridorBytes,
                    corridorCount,
                    routeBytes,
                    routeCount,
                    tripBytes,
                    tripCount,
                    totalBytes,
                    totalQuotaBytes,
                    remainingQuotaBytes,
                    quotaRatio: totalQuotaBytes > 0 ? totalBytes / totalQuotaBytes : 0
                });
            };
            tx.oncomplete = finish;
            tx.onerror = () => resolve(empty);
        });
    }

    async clearTileCache() {
        await this._tx('tiles', 'readwrite', s => s.clear());
    }

    _fallbackBbox(origin, radiusMeters) {
        const lat = Number(origin?.lat);
        const lon = Number(origin?.lon);
        const r = Number.isFinite(Number(radiusMeters)) && Number(radiusMeters) > 0 ? Number(radiusMeters) : 2000;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        const deltaLat = r / 111111.0;
        const deltaLon = r / (111111.0 * Math.max(0.2, Math.cos(lat * Math.PI / 180.0)));
        return [lat - deltaLat, lon - deltaLon, lat + deltaLat, lon + deltaLon];
    }

    validateRegionRecord(record) {
        if (!record || typeof record !== 'object') return { valid: false, reason: 'missing_record' };
        if (record.status && record.status !== 'ready') {
            return { valid: false, reason: `status_${record.status}` };
        }
        const lat = Number(record.origin?.lat);
        const lon = Number(record.origin?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
            return { valid: false, reason: 'invalid_origin' };
        }
        const r = Number(record.radiusMeters);
        if (!Number.isFinite(r) || r <= 0) return { valid: false, reason: 'invalid_radius' };
        const bbox = Array.isArray(record.bbox) ? record.bbox : record.data?.bounds;
        if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) {
            return { valid: false, reason: 'invalid_bbox' };
        }
        const roads = record.data?.roads;
        if (!Array.isArray(roads) || roads.length === 0) {
            return { valid: false, reason: 'empty_roads' };
        }
        for (let i = 0; i < roads.length; i++) {
            const road = roads[i];
            if (!road || !Array.isArray(road.points) || road.points.length < 2) {
                return { valid: false, reason: 'corrupt_road_geometry' };
            }
            for (let j = 0; j < road.points.length; j++) {
                const pt = road.points[j];
                if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
                    return { valid: false, reason: 'corrupt_road_points' };
                }
            }
        }
        return { valid: true, reason: null };
    }

    migrateRegionRecord(rawRecord) {
        if (!rawRecord || typeof rawRecord !== 'object') return null;
        const alreadyV2 = Number(rawRecord.schemaVersion) >= REGION_SCHEMA_VERSION
            && typeof rawRecord.status === 'string'
            && Array.isArray(rawRecord.bbox)
            && rawRecord.bbox.length === 4;

        if (alreadyV2) {
            if (rawRecord.status === 'ready') {
                const check = this.validateRegionRecord(rawRecord);
                if (!check.valid) {
                    return {
                        record: { ...rawRecord, status: 'corrupted', integrityError: check.reason },
                        migrated: true
                    };
                }
            }
            return { record: rawRecord, migrated: false };
        }

        const slApi = typeof globalThis !== 'undefined' ? (globalThis.XMapsSpeedLimit || globalThis.window?.XMapsSpeedLimit) : null;
        const origin = {
            lat: Number(rawRecord.origin?.lat ?? rawRecord.data?.origin?.lat),
            lon: Number(rawRecord.origin?.lon ?? rawRecord.data?.origin?.lon)
        };
        const radiusMeters = Number.isFinite(Number(rawRecord.radiusMeters)) && Number(rawRecord.radiusMeters) > 0
            ? Number(rawRecord.radiusMeters)
            : 2000;
        const bbox = Array.isArray(rawRecord.bbox) && rawRecord.bbox.length === 4
            ? rawRecord.bbox.map(Number)
            : (Array.isArray(rawRecord.data?.bounds) && rawRecord.data.bounds.length === 4
                ? rawRecord.data.bounds.map(Number)
                : this._fallbackBbox(origin, radiusMeters));

        const rawData = rawRecord.data && typeof rawRecord.data === 'object' ? rawRecord.data : null;
        const rawRoads = Array.isArray(rawData?.roads) ? rawData.roads : [];
        const migratedRoads = rawRoads.map((road, idx) => {
            if (!road || typeof road !== 'object') return road;
            const rawMaxspeed = typeof road.maxspeed_raw === 'string'
                ? road.maxspeed_raw
                : (typeof road.maxspeed === 'string' ? road.maxspeed : '');
            const parsedMeta = !road.legal_speed_limit && rawMaxspeed && slApi?.parseRoadSpeedMetadata
                ? slApi.parseRoadSpeedMetadata({ maxspeed: rawMaxspeed })
                : null;
            return {
                id: String(road.id ?? `legacy_${idx}`),
                name: road.name || road.highway || 'Road',
                highway: road.highway || '',
                access: road.access || '',
                foot: road.foot || '',
                motor_vehicle: road.motor_vehicle || '',
                vehicle: road.vehicle || '',
                junction: road.junction || '',
                toll: road.toll || '',
                route: road.route || '',
                ferry: Boolean(road.ferry || road.route === 'ferry' || road.highway === 'ferry'),
                maxspeed_raw: rawMaxspeed,
                legal_speed_limit: road.legal_speed_limit || parsedMeta?.legalLimit || null,
                maxspeed_forward: road.maxspeed_forward || parsedMeta?.legalForward || null,
                maxspeed_backward: road.maxspeed_backward || parsedMeta?.legalBackward || null,
                maxspeed_conditional_only: Boolean(road.maxspeed_conditional_only ?? parsedMeta?.hasConditionalOnly),
                maxspeed_conditional_present: Boolean(road.maxspeed_conditional_present ?? parsedMeta?.hasConditional),
                speed_limit: Number.isFinite(Number(road.speed_limit)) && Number(road.speed_limit) > 0 ? Number(road.speed_limit) : 50,
                one_way: road.one_way === -1 ? -1 : Boolean(road.one_way),
                points: Array.isArray(road.points) ? road.points : []
            };
        });
        const migratedPois = Array.isArray(rawData?.pois) ? rawData.pois : [];
        const downloadedAt = rawRecord.downloadedAt || rawData?.downloaded_at || new Date(0).toISOString();
        const data = rawData ? {
            ...rawData,
            origin,
            bounds: bbox,
            downloaded_at: rawData.downloaded_at || downloadedAt,
            roads: migratedRoads,
            pois: migratedPois
        } : null;

        let nextStatus = rawRecord.status || 'ready';
        let integrityError = rawRecord.integrityError || null;
        const candidate = {
            ...rawRecord,
            schemaVersion: REGION_SCHEMA_VERSION,
            origin,
            radiusMeters,
            bbox,
            downloadedAt,
            status: nextStatus,
            integrityError,
            roadCount: migratedRoads.length,
            poiCount: migratedPois.length,
            sizeBytes: Number.isFinite(Number(rawRecord.sizeBytes)) && Number(rawRecord.sizeBytes) > 0
                ? Number(rawRecord.sizeBytes)
                : (data ? this._measureJsonBytes(data) : 0),
            data
        };
        if (candidate.status === 'ready') {
            const check = this.validateRegionRecord(candidate);
            if (!check.valid) {
                candidate.status = 'corrupted';
                candidate.integrityError = check.reason;
            }
        }
        return { record: candidate, migrated: true };
    }

    async listRegions(options = {}) {
        try {
            const all = await this._tx('regions', 'readonly', s => s.getAll());
            const migratedToPersist = [];
            const normalized = [];
            for (const item of all || []) {
                const res = this.migrateRegionRecord(item);
                if (!res) continue;
                if (res.migrated) migratedToPersist.push(res.record);
                if (options.validOnly && res.record.status !== 'ready') continue;
                normalized.push(res.record);
            }
            if (migratedToPersist.length) {
                for (const rec of migratedToPersist) {
                    await this._tx('regions', 'readwrite', s => s.put(rec)).catch(() => {});
                }
            }
            return normalized.sort((a, b) => (Date.parse(b.downloadedAt) || 0) - (Date.parse(a.downloadedAt) || 0));
        } catch (e) {
            return [];
        }
    }

    estimateRegionSizeBytes(radiusMeters) {
        if (radiusMeters <= 600) return 450 * 1024;
        if (radiusMeters <= 1200) return 1500 * 1024;
        return 4800 * 1024;
    }

    _bboxOverlapRatio(bboxA, bboxB) {
        if (!Array.isArray(bboxA) || !Array.isArray(bboxB) || bboxA.length !== 4 || bboxB.length !== 4) return 0;
        const interS = Math.max(bboxA[0], bboxB[0]);
        const interW = Math.max(bboxA[1], bboxB[1]);
        const interN = Math.min(bboxA[2], bboxB[2]);
        const interE = Math.min(bboxA[3], bboxB[3]);
        if (interN <= interS || interE <= interW) return 0;
        const areaA = Math.max(1e-12, (bboxA[2] - bboxA[0]) * (bboxA[3] - bboxA[1]));
        const interArea = (interN - interS) * (interE - interW);
        return Math.min(1, interArea / areaA);
    }

    async _readResponseJsonWithProgress(resp, regionId, onProgress, signal) {
        const rawLen = typeof resp.headers?.get === 'function' ? resp.headers.get('content-length') : null;
        const contentLength = rawLen ? Number(rawLen) : 0;
        const hasMeasurableLength = Number.isFinite(contentLength) && contentLength > 0;

        if (resp.body && typeof resp.body.getReader === 'function') {
            const reader = resp.body.getReader();
            const chunks = [];
            let received = 0;
            const onAbort = () => {
                try { reader.cancel('aborted'); } catch (e) {}
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            try {
                while (true) {
                    if (signal?.aborted) {
                        const err = new Error('Download aborted');
                        err.name = 'AbortError';
                        throw err;
                    }
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value) {
                        chunks.push(value);
                        received += value.byteLength || value.length || 0;
                        if (onProgress) {
                            if (hasMeasurableLength) {
                                const pct = Math.min(90, Math.max(1, Math.round((received / contentLength) * 90)));
                                onProgress(pct, `Downloading map data (${Math.round(received / 1024)} KB)...`, {
                                    indeterminate: false,
                                    bytesReceived: received,
                                    totalBytes: contentLength,
                                    regionId
                                });
                            } else {
                                onProgress(null, `Downloading map data (${Math.round(received / 1024)} KB)...`, {
                                    indeterminate: true,
                                    bytesReceived: received,
                                    totalBytes: null,
                                    regionId
                                });
                            }
                        }
                    }
                }
            } finally {
                if (signal) signal.removeEventListener('abort', onAbort);
            }
            let totalLen = 0;
            for (const c of chunks) totalLen += c.byteLength || c.length || 0;
            const merged = new Uint8Array(totalLen);
            let offset = 0;
            for (const c of chunks) {
                merged.set(c instanceof Uint8Array ? c : new Uint8Array(c), offset);
                offset += c.byteLength || c.length || 0;
            }
            let text = '';
            if (typeof TextDecoder !== 'undefined') {
                text = new TextDecoder('utf-8').decode(merged);
            } else {
                const chars = [];
                for (let i = 0; i < merged.length; i++) chars.push(String.fromCharCode(merged[i]));
                text = decodeURIComponent(escape(chars.join('')));
            }
            return { json: JSON.parse(text), bytesReceived: totalLen };
        }

        if (onProgress) {
            onProgress(null, 'Downloading map data...', {
                indeterminate: true,
                bytesReceived: 0,
                totalBytes: hasMeasurableLength ? contentLength : null,
                regionId
            });
        }
        const json = await resp.json();
        return { json, bytesReceived: hasMeasurableLength ? contentLength : 0 };
    }

    cancelDownload(regionId) {
        const entry = this.activeDownloads.get(regionId);
        if (entry?.controller) {
            entry.controller.abort();
            return true;
        }
        return false;
    }

    async renameRegion(id, newName) {
        const trimmed = typeof newName === 'string' ? newName.trim().slice(0, 80) : '';
        if (!trimmed) throw new Error('Region name cannot be empty.');
        const existing = await this.getRegion(id);
        if (!existing) throw new Error('Region not found.');
        const updated = { ...existing, name: trimmed, updatedAt: new Date().toISOString() };
        await this._tx('regions', 'readwrite', s => s.put(updated));
        return updated;
    }

    async retryRegionDownload(id, options = {}) {
        const existing = await this.getRegion(id);
        if (!existing) throw new Error('Region not found.');
        return this.downloadRegion({
            id: existing.id,
            name: options.name || existing.name,
            lat: existing.origin?.lat,
            lon: existing.origin?.lon,
            radiusMeters: existing.radiusMeters || 1000,
            overwrite: true,
            onProgress: options.onProgress,
            signal: options.signal
        });
    }

    async downloadRegion({ id, name, lat, lon, radiusMeters = 1000, overwrite = false, onProgress, signal }) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            throw new Error('Choose a valid geographic center.');
        }

        const radius = Number.isFinite(Number(radiusMeters)) && Number(radiusMeters) > 0 ? Number(radiusMeters) : 1000;
        const scale = 6371000 * Math.PI / 180;
        const dlat = radius / scale;
        const dlon = dlat / Math.max(0.2, Math.cos(lat * Math.PI / 180));
        const bounds = [lat - dlat, lon - dlon, lat + dlat, lon + dlon];

        const existing = await this.listRegions();
        const existingTarget = id ? existing.find(r => r.id === id) : null;
        if (id && this.activeDownloads.has(id)) {
            throw new Error('This region download is already in progress.');
        }

        const duplicate = existing.find((r) => {
            if (id && r.id === id) return true;
            if (!r.origin) return false;
            const dLat = (r.origin.lat - lat) * 111320;
            const dLon = (r.origin.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180);
            const closeCenter = Math.hypot(dLat, dLon) < Math.min(r.radiusMeters || 1000, radius) * 0.45
                && Math.abs((r.radiusMeters || 1000) - radius) < 300;
            const overlapRatio = this._bboxOverlapRatio(bounds, r.bbox);
            return closeCenter || overlapRatio >= 0.70;
        });

        if (duplicate && !id && !overwrite) {
            if (duplicate.status === 'downloading') {
                throw new Error(`Region "${duplicate.name}" is already downloading.`);
            }
            if (duplicate.status === 'ready') {
                const overlapPct = Math.round(this._bboxOverlapRatio(bounds, duplicate.bbox) * 100);
                throw new Error(`Area overlaps existing region "${duplicate.name}" (${overlapPct}%). Use Update instead.`);
            }
        }

        const targetId = id || (duplicate && overwrite ? duplicate.id : `reg_${Date.now()}`);
        const regionLabel = (typeof name === 'string' && name.trim()) ? name.trim().slice(0, 80) : `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
        const preserveExistingReady = existingTarget?.status === 'ready' || (duplicate && overwrite && duplicate.status === 'ready');

        const usage = await this.getCacheUsage();
        const estBytes = this.estimateRegionSizeBytes(radius);
        const existingBytes = (existingTarget?.sizeBytes || (duplicate && overwrite ? duplicate.sizeBytes : 0) || 0);
        const projectedTotal = Math.max(0, usage.totalBytes - existingBytes) + estBytes;
        if (projectedTotal > usage.totalQuotaBytes) {
            throw new Error('Offline storage limit exceeded. Increase quota or delete unused regions.');
        }

        const nativePlugin = typeof window !== 'undefined' && window.Capacitor?.Plugins?.XMapsNative;
        if (nativePlugin) {
            try {
                const storage = await nativePlugin.getStorageStats();
                const needed = estBytes + 20 * 1024 * 1024;
                if (storage && Number.isFinite(storage.freeBytes) && storage.freeBytes > 0 && storage.freeBytes < needed) {
                    throw new Error('Insufficient device storage available for this map region.');
                }
            } catch (err) {
                if (err.message && err.message.includes('Insufficient')) throw err;
            }
        }

        const internalController = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const effectiveSignal = internalController ? internalController.signal : signal;
        if (signal && internalController) {
            if (signal.aborted) internalController.abort();
            else signal.addEventListener('abort', () => internalController.abort(), { once: true });
        }
        this.activeDownloads.set(targetId, { controller: internalController, name: regionLabel, startedAt: Date.now() });

        const persistStatus = async (status, extra = {}) => {
            if (preserveExistingReady) return;
            const stub = {
                id: targetId,
                schemaVersion: REGION_SCHEMA_VERSION,
                name: regionLabel,
                origin: { lat, lon },
                radiusMeters: radius,
                bbox: bounds,
                downloadedAt: existingTarget?.downloadedAt || new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                sizeBytes: 0,
                roadCount: 0,
                poiCount: 0,
                status,
                data: null,
                ...extra
            };
            await this._tx('regions', 'readwrite', s => s.put(stub)).catch(() => {});
        };

        try {
            await persistStatus('downloading', { error: null, bytesReceived: 0 });
            if (onProgress) {
                onProgress(null, 'Requesting OpenStreetMap road data...', {
                    indeterminate: true,
                    bytesReceived: 0,
                    totalBytes: null,
                    regionId: targetId
                });
            }

            const query = `[out:json][timeout:30];(way["highway"]["area"!="yes"](${bounds.join(',')});node["amenity"~"fuel|charging_station|hospital|pharmacy|atm|parking|restaurant|cafe"](${bounds.join(',')});node["charging_station"](${bounds.join(',')}););out geom;`;
            const resp = await fetch('https://overpass-api.de/api/interpreter', {
                method: 'POST',
                body: new URLSearchParams({ data: query }),
                signal: effectiveSignal
            });
            if (!resp.ok) {
                throw new Error(`Map server error (${resp.status}). Check connection and retry.`);
            }

            const { json: result, bytesReceived } = await this._readResponseJsonWithProgress(resp, targetId, onProgress, effectiveSignal);
            if (!result || typeof result !== 'object') {
                throw new Error('Corrupt map server payload.');
            }
            if (result.remark) {
                throw new Error('Map server returned partial data. Try a smaller area.');
            }

            if (onProgress) {
                onProgress(92, 'Parsing road network & intersections...', {
                    indeterminate: false,
                    bytesReceived,
                    totalBytes: bytesReceived || null,
                    regionId: targetId
                });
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

            if (onProgress) {
                onProgress(96, 'Verifying integrity & saving offline package...', {
                    indeterminate: false,
                    bytesReceived,
                    totalBytes: bytesReceived || null,
                    regionId: targetId
                });
            }

            const regionData = {
                origin: { lat, lon },
                bounds,
                downloaded_at: new Date().toISOString(),
                roads,
                pois
            };
            const sizeBytes = this._measureJsonBytes(regionData);
            const usageBeforeSave = await this.getCacheUsage();
            const committedWithoutTarget = Math.max(0, usageBeforeSave.totalBytes - existingBytes);
            if (committedWithoutTarget + sizeBytes > usageBeforeSave.totalQuotaBytes) {
                throw new Error('Offline storage limit exceeded while saving region.');
            }

            const regionRecord = {
                id: targetId,
                schemaVersion: REGION_SCHEMA_VERSION,
                name: regionLabel,
                origin: { lat, lon },
                radiusMeters: radius,
                bbox: bounds,
                downloadedAt: regionData.downloaded_at,
                updatedAt: regionData.downloaded_at,
                sizeBytes,
                roadCount: roads.length,
                poiCount: pois.length,
                status: 'ready',
                error: null,
                integrityError: null,
                data: regionData
            };
            const check = this.validateRegionRecord(regionRecord);
            if (!check.valid) {
                throw new Error(`Region integrity verification failed (${check.reason}).`);
            }

            await this._tx('regions', 'readwrite', s => s.put(regionRecord));
            if (onProgress) {
                onProgress(100, 'Offline region saved', {
                    indeterminate: false,
                    bytesReceived: sizeBytes,
                    totalBytes: sizeBytes,
                    regionId: targetId
                });
            }
            return regionRecord;
        } catch (err) {
            const isAbort = err?.name === 'AbortError' || effectiveSignal?.aborted;
            await persistStatus(isAbort ? 'cancelled' : 'failed', {
                error: isAbort ? 'Download cancelled' : (err?.message || 'Download failed')
            });
            throw err;
        } finally {
            this.activeDownloads.delete(targetId);
        }
    }

    async deleteRegion(id) {
        if (this.protectedRegionIds.has(id)) {
            throw new Error('Cannot delete an offline region required by active navigation.');
        }
        await this._tx('regions', 'readwrite', s => s.delete(id));
    }

    async getRegion(id) {
        const raw = await this._tx('regions', 'readonly', s => s.get(id));
        if (!raw) return null;
        const res = this.migrateRegionRecord(raw);
        if (!res) return null;
        if (res.migrated) {
            await this._tx('regions', 'readwrite', s => s.put(res.record)).catch(() => {});
        }
        return res.record;
    }

    async saveActiveRoute(routeBundle) {
        if (!routeBundle) return;
        const record = { key: 'active_route', ...routeBundle, savedAt: Date.now() };
        record.bytes = this._measureJsonBytes(record);
        await this._tx('routes', 'readwrite', s => s.put(record));
    }

    async getActiveRoute() {
        try {
            return await this._tx('routes', 'readonly', s => s.get('active_route'));
        } catch (e) {
            return null;
        }
    }

    async saveNavigation(key, bundle) {
        const payload = { key, nav: bundle, savedAt: Date.now() };
        payload.bytes = this._measureJsonBytes(payload);
        await this._tx('routes', 'readwrite', s => s.put(payload));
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
        const bytes = this._measureJsonBytes(data);
        const usage = await this.getCacheUsage();
        const existing = await this._tx('corridors', 'readonly', s => s.getAll());
        const existingItem = (existing || []).find(r => r.key === key);
        const existingKeyBytes = existingItem?.bytes || 0;
        const others = (existing || []).filter(r => r.key !== key);
        let used = others.reduce((sum, r) => sum + (r.bytes || 0), 0);
        others.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
        const maxBudgetByQuota = Math.max(0, usage.totalQuotaBytes - (usage.totalBytes - usage.corridorBytes));
        const effectiveCorridorCap = Math.min(this.corridorLimitBytes, Math.max(bytes > 0 ? existingKeyBytes : 0, maxBudgetByQuota));
        const evicted = [];
        while (others.length && used + bytes > effectiveCorridorCap) {
            const oldest = others.shift();
            used -= oldest.bytes || 0;
            evicted.push(oldest.key);
        }
        if (used + bytes > effectiveCorridorCap) return false;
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

    getTripSettings() {
        const prefs = this._readPrefs();
        const api = typeof globalThis !== 'undefined' ? (globalThis.XMapsTripHistory || globalThis.window?.XMapsTripHistory) : null;
        return api
            ? api.normalizeTripSettings(prefs)
            : { recordingEnabled: prefs.tripRecordingEnabled !== false, retentionDays: Number.isFinite(Number(prefs.tripRetentionDays)) ? Number(prefs.tripRetentionDays) : 90 };
    }

    setTripSettings(patch = {}) {
        const current = this.getTripSettings();
        const api = typeof globalThis !== 'undefined' ? (globalThis.XMapsTripHistory || globalThis.window?.XMapsTripHistory) : null;
        const merged = api
            ? api.normalizeTripSettings({
                tripRecordingEnabled: patch.recordingEnabled !== undefined ? patch.recordingEnabled : current.recordingEnabled,
                tripRetentionDays: patch.retentionDays !== undefined ? patch.retentionDays : current.retentionDays
            })
            : {
                recordingEnabled: patch.recordingEnabled !== undefined ? Boolean(patch.recordingEnabled) : current.recordingEnabled,
                retentionDays: patch.retentionDays !== undefined ? Number(patch.retentionDays) : current.retentionDays
            };
        this._writePrefs({
            tripRecordingEnabled: merged.recordingEnabled,
            tripRetentionDays: merged.retentionDays
        });
        return merged;
    }

    async saveTrip(rawTrip) {
        const api = typeof globalThis !== 'undefined' ? (globalThis.XMapsTripHistory || globalThis.window?.XMapsTripHistory) : null;
        const normalized = api ? api.normalizeTripRecord(rawTrip) : rawTrip;
        if (!normalized) return null;
        const record = { ...normalized };
        record.bytes = this._measureJsonBytes(record);
        await this._tx('trips', 'readwrite', s => s.put(record));
        await this.pruneExpiredTrips();
        return record;
    }

    async listTrips() {
        try {
            const all = await this._tx('trips', 'readonly', s => s.getAll());
            const api = typeof globalThis !== 'undefined' ? (globalThis.XMapsTripHistory || globalThis.window?.XMapsTripHistory) : null;
            const list = (all || [])
                .map(r => (api ? api.normalizeTripRecord(r) : r))
                .filter(Boolean)
                .sort((a, b) => (Date.parse(b.endedAt) || 0) - (Date.parse(a.endedAt) || 0));
            return list;
        } catch (e) {
            return [];
        }
    }

    async getTrip(id) {
        const raw = await this._tx('trips', 'readonly', s => s.get(id)).catch(() => null);
        if (!raw) return null;
        const api = typeof globalThis !== 'undefined' ? (globalThis.XMapsTripHistory || globalThis.window?.XMapsTripHistory) : null;
        return api ? api.normalizeTripRecord(raw) : raw;
    }

    async deleteTrip(id) {
        await this._tx('trips', 'readwrite', s => s.delete(id));
    }

    async clearTrips() {
        await this._tx('trips', 'readwrite', s => s.clear());
    }

    async pruneExpiredTrips(now = Date.now()) {
        const { retentionDays } = this.getTripSettings();
        if (!retentionDays || retentionDays <= 0) return [];
        const all = await this.listTrips();
        const api = typeof globalThis !== 'undefined' ? (globalThis.XMapsTripHistory || globalThis.window?.XMapsTripHistory) : null;
        if (!api) return [];
        const { expiredIds } = api.filterExpiredTrips(all, retentionDays, now);
        for (const id of expiredIds) {
            await this._tx('trips', 'readwrite', s => s.delete(id)).catch(() => {});
        }
        return expiredIds;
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
        const collectionIds = Array.isArray(place.collectionIds)
            ? [...new Set(place.collectionIds.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))]
            : [];
        return {
            id: typeof place.id === 'string' && place.id.trim() ? place.id.trim() : key,
            key,
            name: rawName || key,
            address,
            category,
            isFavourite: Boolean(place.isFavourite || category === 'favourite'),
            collectionIds,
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
        localStorage.setItem('xmaps_saved_places', JSON.stringify([...anchors, ...others.slice(0, Math.max(0, 200 - anchors.length))]));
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
                collectionIds: [...new Set([...(existing.collectionIds || []), ...(normalized.collectionIds || [])])],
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
            collectionIds: Array.isArray(prev.collectionIds) ? [...prev.collectionIds] : [],
            updatedAt: Date.now()
        };
        this._writeSavedPlaces(list);
        if (list[idx].id === 'home' || list[idx].id === 'work') {
            this._writeAnchorRaw(list[idx].id, list[idx]);
        }
        return list[idx];
    }

    getCollections() {
        try {
            if (typeof localStorage === 'undefined') return [];
            const raw = JSON.parse(localStorage.getItem('xmaps_place_collections_v1') || '[]');
            if (!Array.isArray(raw)) return [];
            return raw.filter(c => c && typeof c.id === 'string' && typeof c.name === 'string' && c.name.trim());
        } catch {
            return [];
        }
    }

    _writeCollections(list) {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem('xmaps_place_collections_v1', JSON.stringify(list.slice(0, 40)));
    }

    createCollection({ name, icon = 'bookmark' } = {}) {
        const clean = typeof name === 'string' ? name.trim().slice(0, 48) : '';
        if (!clean) throw new Error('Collection name required');
        const list = this.getCollections();
        if (list.some(c => c.name.toLowerCase() === clean.toLowerCase())) {
            throw new Error('Collection already exists');
        }
        const safeIcon = ['bookmark', 'food', 'cafe', 'nature', 'travel', 'shopping', 'medical', 'work', 'star'].includes(icon)
            ? icon
            : 'bookmark';
        const col = {
            id: `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: clean,
            icon: safeIcon,
            createdAt: Date.now(),
            updatedAt: Date.now()
        };
        list.unshift(col);
        this._writeCollections(list);
        return col;
    }

    renameCollection(id, newName, icon) {
        const clean = typeof newName === 'string' ? newName.trim().slice(0, 48) : '';
        if (!clean) return null;
        const list = this.getCollections();
        const idx = list.findIndex(c => c.id === id);
        if (idx < 0) return null;
        const safeIcon = icon && ['bookmark', 'food', 'cafe', 'nature', 'travel', 'shopping', 'medical', 'work', 'star'].includes(icon)
            ? icon
            : list[idx].icon;
        list[idx] = { ...list[idx], name: clean, icon: safeIcon, updatedAt: Date.now() };
        this._writeCollections(list);
        return list[idx];
    }

    deleteCollection(id) {
        const list = this.getCollections();
        const next = list.filter(c => c.id !== id);
        if (next.length === list.length) return false;
        this._writeCollections(next);
        const places = this.getSavedPlaces().map(p => ({
            ...p,
            collectionIds: (p.collectionIds || []).filter(cid => cid !== id)
        }));
        this._writeSavedPlaces(places);
        return true;
    }

    setPlaceCollection(idOrKey, collectionId, member = true) {
        if (!collectionId) return null;
        const list = this.getSavedPlaces();
        const needle = String(idOrKey || '').trim();
        const idx = list.findIndex(p => p.id === needle || p.key === needle);
        if (idx < 0) return null;
        const set = new Set(list[idx].collectionIds || []);
        if (member) set.add(collectionId);
        else set.delete(collectionId);
        list[idx] = { ...list[idx], collectionIds: [...set], updatedAt: Date.now() };
        this._writeSavedPlaces(list);
        if (list[idx].id === 'home' || list[idx].id === 'work') {
            this._writeAnchorRaw(list[idx].id, list[idx]);
        }
        return list[idx];
    }

    querySavedPlaces({ filter = 'all', collectionId = null, query = '', sortBy = 'recent' } = {}) {
        let list = filter === 'favourites' ? this.getFavouritePlaces() : this.getSavedPlaces();
        if (collectionId) {
            list = list.filter(p => Array.isArray(p.collectionIds) && p.collectionIds.includes(collectionId));
        }
        const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
        if (q) {
            list = list.filter(p =>
                (p.name || '').toLowerCase().includes(q) ||
                (p.address || '').toLowerCase().includes(q)
            );
        }
        if (sortBy === 'name') {
            return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        }
        return [...list].sort((a, b) => (b.updatedAt || b.savedAt || 0) - (a.updatedAt || a.savedAt || 0));
    }

    importValidatedPlaces(validPlaces, { skipDuplicates = true, collectionId = null } = {}) {
        const list = this.getSavedPlaces();
        const existingKeys = new Set(list.map(p => p.key));
        let importedCount = 0;
        let skippedDuplicates = 0;
        for (const raw of (validPlaces || [])) {
            const norm = this._normalizePlace(raw, raw?.category === 'favourite' ? 'favourite' : 'saved');
            if (!norm) continue;
            if (existingKeys.has(norm.key)) {
                skippedDuplicates++;
                if (collectionId && !skipDuplicates) {
                    this.setPlaceCollection(norm.key, collectionId, true);
                }
                continue;
            }
            if (collectionId) norm.collectionIds = [collectionId];
            this.savePlace(norm, { category: norm.category, isFavourite: norm.isFavourite });
            existingKeys.add(norm.key);
            importedCount++;
        }
        return { importedCount, skippedDuplicates };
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

    async setTripActualExpense(id, amount) {
        const trip = await this.getTrip(id);
        if (!trip) return null;
        const val = amount === null || amount === '' ? null : Number(amount);
        trip.actualExpense = (val !== null && Number.isFinite(val) && val >= 0)
            ? Math.round(val * 100) / 100
            : null;
        return this.saveTrip(trip);
    }

    getOfflineUpdatePrefs() {
        const defaults = { autoUpdateEnabled: false, wifiOnly: true, maxAgeDays: 14, minBatteryPct: 20 };
        try {
            if (typeof localStorage === 'undefined') return defaults;
            const raw = JSON.parse(localStorage.getItem('xmaps_offline_update_prefs_v1') || 'null');
            if (!raw || typeof raw !== 'object') return defaults;
            const days = [7, 14, 30].includes(Number(raw.maxAgeDays)) ? Number(raw.maxAgeDays) : 14;
            const minBat = Number.isFinite(Number(raw.minBatteryPct)) ? Math.min(80, Math.max(10, Number(raw.minBatteryPct))) : 20;
            return {
                autoUpdateEnabled: Boolean(raw.autoUpdateEnabled),
                wifiOnly: raw.wifiOnly !== false,
                maxAgeDays: days,
                minBatteryPct: minBat
            };
        } catch {
            return defaults;
        }
    }

    setOfflineUpdatePrefs(patch = {}) {
        const cur = this.getOfflineUpdatePrefs();
        const merged = {
            ...cur,
            ...(patch && typeof patch === 'object' ? patch : {})
        };
        const days = [7, 14, 30].includes(Number(merged.maxAgeDays)) ? Number(merged.maxAgeDays) : cur.maxAgeDays;
        const next = {
            autoUpdateEnabled: Boolean(merged.autoUpdateEnabled),
            wifiOnly: merged.wifiOnly !== false,
            maxAgeDays: days,
            minBatteryPct: Number.isFinite(Number(merged.minBatteryPct)) ? Math.min(80, Math.max(10, Number(merged.minBatteryPct))) : 20
        };
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('xmaps_offline_update_prefs_v1', JSON.stringify(next));
        }
        return next;
    }

    detectOutdatedRegions(regions = [], maxAgeDays = null, now = Date.now()) {
        const days = Number.isFinite(Number(maxAgeDays)) ? Number(maxAgeDays) : this.getOfflineUpdatePrefs().maxAgeDays;
        const cutoffMs = Math.max(1, days) * 86400000;
        return (regions || []).filter(reg => {
            if (!reg || (reg.status && reg.status !== 'ready')) return false;
            const ts = Date.parse(reg.downloadedAt || '') || 0;
            return ts > 0 && (now - ts) >= cutoffMs;
        });
    }

    async runAutoOfflineUpdates({ capabilities = {}, isNavigating = false, signal = null, onProgress = null, forceCheck = false } = {}) {
        const prefs = this.getOfflineUpdatePrefs();
        if (isNavigating) return { skipped: true, reason: 'active_navigation', updatedIds: [], failedIds: [] };
        if (!prefs.autoUpdateEnabled && !forceCheck) return { skipped: true, reason: 'disabled', updatedIds: [], failedIds: [] };
        if (capabilities.online === false) return { skipped: true, reason: 'offline', updatedIds: [], failedIds: [] };
        if (prefs.wifiOnly && capabilities.unmetered === false) return { skipped: true, reason: 'wifi_required', updatedIds: [], failedIds: [] };
        const batPct = Number(capabilities.battery?.pct);
        const charging = Boolean(capabilities.battery?.charging);
        if (Number.isFinite(batPct) && batPct < prefs.minBatteryPct && !charging) {
            return { skipped: true, reason: 'low_battery', updatedIds: [], failedIds: [] };
        }
        const regions = await this.listRegions({ validOnly: true });
        const outdated = this.detectOutdatedRegions(regions, prefs.maxAgeDays);
        if (!outdated.length) return { skipped: false, outdatedCount: 0, updatedIds: [], failedIds: [] };
        const updatedIds = [];
        const failedIds = [];
        for (const reg of outdated) {
            if (signal?.aborted || this.isRegionProtected(reg.id)) continue;
            try {
                await this.downloadRegion({
                    id: reg.id,
                    name: reg.name,
                    lat: reg.origin.lat,
                    lon: reg.origin.lon,
                    radiusMeters: reg.radiusMeters,
                    overwrite: true,
                    signal,
                    onProgress
                });
                updatedIds.push(reg.id);
            } catch {
                failedIds.push(reg.id);
            }
        }
        return { skipped: false, outdatedCount: outdated.length, updatedIds, failedIds };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = XMapsMapStore;
} else if (typeof window !== 'undefined') {
    window.XMapsMapStore = XMapsMapStore;
}
