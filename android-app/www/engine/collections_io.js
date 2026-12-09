(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.XMapsCollectionsIo = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    const COLLECTION_ICONS = ['bookmark', 'food', 'cafe', 'nature', 'travel', 'shopping', 'medical', 'work', 'star'];
    const MAX_IMPORT_CHARS = 5 * 1024 * 1024;

    function coordKey(lat, lon) {
        return `${Number(lat).toFixed(5)},${Number(lon).toFixed(5)}`;
    }

    function xmlEscape(val) {
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    function xmlUnescape(val) {
        return String(val ?? '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&amp;/g, '&');
    }

    function csvCell(val) {
        if (val === null || val === undefined) return '';
        const s = String(val);
        if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
        return s;
    }

    function parseCsvLine(line) {
        const out = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (inQuotes) {
                if (ch === '"' && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else if (ch === '"') {
                    inQuotes = false;
                } else {
                    cur += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                out.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        out.push(cur.trim());
        return out;
    }

    function validateCandidate(raw, errors, idxLabel) {
        const coordinate = value => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
        const lat = coordinate(raw?.lat);
        const lon = coordinate(raw?.lon);
        const name = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 80) : '';
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -85 || lat > 85 || lon < -180 || lon > 180) {
            errors.push(`${idxLabel}: invalid coordinates`);
            return null;
        }
        if (!name) {
            errors.push(`${idxLabel}: missing place name`);
            return null;
        }
        const address = typeof raw?.address === 'string' ? raw.address.trim().slice(0, 180) : '';
        const catRaw = String(raw?.category || 'saved').toLowerCase();
        const category = catRaw === 'favourite' || catRaw === 'favorite' ? 'favourite' : 'saved';
        const isFavourite = Boolean(raw?.isFavourite) || category === 'favourite';
        return { name, lat, lon, address, category, isFavourite, key: coordKey(lat, lon) };
    }

    function parseGeoJson(text) {
        const doc = JSON.parse(text);
        if (!doc || typeof doc !== 'object') throw new Error('Invalid GeoJSON object');
        const features = doc.type === 'FeatureCollection' && Array.isArray(doc.features)
            ? doc.features
            : (doc.type === 'Feature' ? [doc] : []);
        const validPlaces = [];
        const errors = [];
        features.slice(0, 500).forEach((f, i) => {
            const geom = f?.geometry;
            const coords = geom?.type === 'Point' && Array.isArray(geom.coordinates) ? geom.coordinates : null;
            if (!coords || coords.length < 2) {
                errors.push(`Feature ${i + 1}: non-point geometry skipped`);
                return;
            }
            const p = f.properties || {};
            const cand = validateCandidate({
                name: p.name || p.title || p.label || '',
                lon: coords[0],
                lat: coords[1],
                address: p.address || p.description || '',
                category: p.category || 'saved',
                isFavourite: p.isFavourite || p.favourite
            }, errors, `Feature ${i + 1}`);
            if (cand) validPlaces.push(cand);
        });
        return { format: 'geojson', validPlaces, errors };
    }

    function parseGpx(text) {
        if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('GPX declarations are not allowed');
        if (typeof DOMParser !== 'undefined') {
            const doc = new DOMParser().parseFromString(text, 'application/xml');
            if (doc.documentElement?.localName !== 'gpx' || doc.getElementsByTagName('parsererror').length) throw new Error('Invalid GPX XML');
        } else if (!/^(?:<\?xml[^?]*\?>\s*)?<gpx\b[\s\S]*<\/gpx>\s*$/i.test(text)) {
            throw new Error('Invalid GPX XML');
        }
        const wptRegex = /<wpt\b([^>]*)>([\s\S]*?)<\/wpt>/gi;
        const validPlaces = [];
        const errors = [];
        let m;
        let idx = 0;
        while ((m = wptRegex.exec(text)) !== null && idx < 500) {
            idx++;
            const attrs = m[1] || '';
            const body = m[2] || '';
            const latM = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
            const lonM = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
            const nameM = body.match(/<name>([\s\S]*?)<\/name>/i);
            const descM = body.match(/<(?:desc|cmt)>([\s\S]*?)<\/(?:desc|cmt)>/i);
            const typeM = body.match(/<type>([\s\S]*?)<\/type>/i);
            const cand = validateCandidate({
                name: nameM ? xmlUnescape(nameM[1]) : '',
                lat: latM ? latM[1] : NaN,
                lon: lonM ? lonM[1] : NaN,
                address: descM ? xmlUnescape(descM[1]) : '',
                category: typeM ? xmlUnescape(typeM[1]) : 'saved'
            }, errors, `Waypoint ${idx}`);
            if (cand) validPlaces.push(cand);
        }
        if (idx === 0) throw new Error('No GPX waypoints (<wpt>) found');
        return { format: 'gpx', validPlaces, errors };
    }

    function parseCsv(text) {
        const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length < 2) throw new Error('CSV must include header row and at least one place');
        const headers = parseCsvLine(lines[0]).map(h => h.toLowerCase());
        const latIdx = headers.findIndex(h => h === 'lat' || h === 'latitude');
        const lonIdx = headers.findIndex(h => h === 'lon' || h === 'lng' || h === 'longitude');
        const nameIdx = headers.findIndex(h => h === 'name' || h === 'title' || h === 'label');
        if (latIdx < 0 || lonIdx < 0 || nameIdx < 0) {
            throw new Error('CSV requires name, lat, and lon columns');
        }
        const addrIdx = headers.findIndex(h => h === 'address' || h === 'desc' || h === 'description');
        const catIdx = headers.findIndex(h => h === 'category' || h === 'type');
        const validPlaces = [];
        const errors = [];
        for (let i = 1; i < lines.length && validPlaces.length + errors.length < 500; i++) {
            const cols = parseCsvLine(lines[i]);
            const cand = validateCandidate({
                name: cols[nameIdx] || '',
                lat: cols[latIdx],
                lon: cols[lonIdx],
                address: addrIdx >= 0 ? cols[addrIdx] || '' : '',
                category: catIdx >= 0 ? cols[catIdx] || 'saved' : 'saved'
            }, errors, `Row ${i}`);
            if (cand) validPlaces.push(cand);
        }
        return { format: 'csv', validPlaces, errors };
    }

    function previewPlacesImport(text, filenameHint = '', existingPlaces = []) {
        const raw = String(text || '').trim();
        if (!raw) throw new Error('Selected file is empty');
        if (raw.length > MAX_IMPORT_CHARS) throw new Error('Import file is too large');
        const hint = String(filenameHint || '').toLowerCase();
        let parsed;
        if (hint.endsWith('.geojson') || hint.endsWith('.json') || raw.startsWith('{')) {
            parsed = parseGeoJson(raw);
        } else if (hint.endsWith('.gpx') || raw.startsWith('<')) {
            parsed = parseGpx(raw);
        } else {
            parsed = parseCsv(raw);
        }
        const existingKeys = new Set((existingPlaces || []).map(p => coordKey(p.lat, p.lon)));
        const seenImport = new Set();
        const toImport = [];
        const duplicates = [];
        for (const p of parsed.validPlaces) {
            if (existingKeys.has(p.key) || seenImport.has(p.key)) {
                duplicates.push(p);
            } else {
                seenImport.add(p.key);
                toImport.push(p);
            }
        }
        return {
            format: parsed.format,
            validPlaces: toImport,
            duplicates,
            invalidCount: parsed.errors.length,
            errors: parsed.errors.slice(0, 10)
        };
    }

    function placesToGeoJson(places, title = 'X MAPS Saved Places') {
        const list = Array.isArray(places) ? places : [];
        return JSON.stringify({
            type: 'FeatureCollection',
            name: title,
            features: list.map(p => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [Number(p.lon), Number(p.lat)] },
                properties: {
                    name: p.name || 'Saved Place',
                    address: p.address || '',
                    category: p.category || 'saved',
                    isFavourite: Boolean(p.isFavourite || p.category === 'favourite')
                }
            }))
        }, null, 2);
    }

    function placesToGpx(places, title = 'X MAPS Saved Places') {
        const list = Array.isArray(places) ? places : [];
        const wpts = list.map(p => [
            `  <wpt lat="${Number(p.lat).toFixed(6)}" lon="${Number(p.lon).toFixed(6)}">`,
            `    <name>${xmlEscape(p.name || 'Saved Place')}</name>`,
            p.address ? `    <desc>${xmlEscape(p.address)}</desc>` : '',
            `    <type>${xmlEscape(p.category || 'saved')}</type>`,
            '  </wpt>'
        ].filter(Boolean).join('\n')).join('\n');
        return [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<gpx version="1.1" creator="X MAPS" xmlns="http://www.topografix.com/GPX/1/1">',
            `  <metadata><name>${xmlEscape(title)}</name></metadata>`,
            wpts,
            '</gpx>'
        ].filter(Boolean).join('\n');
    }

    function placesToCsv(places) {
        const list = Array.isArray(places) ? places : [];
        const header = 'name,lat,lon,address,category,isFavourite';
        const rows = list.map(p => [
            csvCell(p.name || ''),
            csvCell(Number(p.lat).toFixed(6)),
            csvCell(Number(p.lon).toFixed(6)),
            csvCell(p.address || ''),
            csvCell(p.category || 'saved'),
            csvCell(Boolean(p.isFavourite || p.category === 'favourite'))
        ].join(','));
        return [header, ...rows].join('\n');
    }

    return {
        COLLECTION_ICONS,
        MAX_IMPORT_CHARS,
        previewPlacesImport,
        placesToGeoJson,
        placesToGpx,
        placesToCsv
    };
});
