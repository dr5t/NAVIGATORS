function geoMeters(a, b) {
    const R = 6371000;
    const dLat = (b[0] - a[0]) * Math.PI / 180;
    const dLon = (b[1] - a[1]) * Math.PI / 180;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

class NavigatorsRouter {
    constructor() {
        this.baseUrl = 'https://router.project-osrm.org/route/v1';
    }

    async route(startLat, startLon, endLat, endLon, localMap = null, options = {}) {
        const mode = options.mode === 'walking' ? 'walking' : 'driving';
        const forceOffline = Boolean(options.forceOffline);
        const isOnline = options.isOnline !== undefined ? Boolean(options.isOnline) : (typeof navigator !== 'undefined' ? navigator.onLine : false);

        if (!Number.isFinite(startLat) || !Number.isFinite(startLon) ||
            !Number.isFinite(endLat) || !Number.isFinite(endLon)) {
            return { success: false, error: 'Invalid start or destination coordinates.' };
        }

        if (!forceOffline && isOnline) {
            try {
                const onlineResult = await this.routeOnline(startLat, startLon, endLat, endLon, mode);
                if (onlineResult.success) {
                    return onlineResult;
                }
            } catch (err) {
            }
        }

        if (localMap && localMap.data && Array.isArray(localMap.data.roads) && localMap.data.roads.length > 0) {
            return this.routeOffline(startLat, startLon, endLat, endLon, localMap, mode);
        }

        if (isOnline) {
            try {
                const retry = await this.routeOnline(startLat, startLon, endLat, endLon, mode);
                if (retry.success) return retry;
            } catch (err) {
            }
        }

        return {
            success: false,
            error: isOnline
                ? 'Routing service unavailable and no offline map covers this area.'
                : 'Offline mode active and no downloaded road map covers this area.'
        };
    }

    static distanceMeters(coords) {
        let total = 0;
        for (let i = 1; i < (coords ? coords.length : 0); i++) {
            total += geoMeters(coords[i - 1], coords[i]);
        }
        return total;
    }

    static isValid(route, origin, dest) {
        if (!route || typeof route !== 'object') return false;
        const coords = route.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return false;
        if (!coords.every(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))) return false;
        if (!Number.isFinite(route.distance_m) || route.distance_m <= 0) return false;
        const length = NavigatorsRouter.distanceMeters(coords);
        if (length <= 0 || route.distance_m < length * 0.5 || route.distance_m > length * 1.5) return false;
        if (origin && geoMeters(coords[0], [origin.lat, origin.lon]) > 250) return false;
        if (dest && geoMeters(coords[coords.length - 1], [dest.lat, dest.lon]) > 250) return false;
        return Array.isArray(route.steps) && route.steps.length > 0;
    }

    async routeOnline(startLat, startLon, endLat, endLon, mode = 'driving') {
        const profile = mode === 'walking' ? 'foot' : 'driving';
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 7000);

        try {
            const url = `${this.baseUrl}/${profile}/${startLon},${startLat};${endLon},${endLat}?overview=full&geometries=geojson&steps=true&alternatives=true`;
            const resp = await fetch(url, { signal: controller.signal });
            if (!resp.ok) {
                return { success: false, error: `Routing service returned ${resp.status}` };
            }
            const data = await resp.json();
            if (data.code !== 'Ok' || !data.routes || !data.routes.length) {
                return { success: false, error: data.message || 'No route found between points.' };
            }

            const parsedRoutes = data.routes.map((route) => {
                const coordinates = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
                const steps = [];
                if (route.legs && route.legs[0] && route.legs[0].steps) {
                    for (const step of route.legs[0].steps) {
                        const mType = step.maneuver?.type || 'turn';
                        const mMod = step.maneuver?.modifier || '';
                        const rName = step.name || 'road';
                        const maneuverLoc = Array.isArray(step.maneuver?.location)
                            ? [step.maneuver.location[1], step.maneuver.location[0]]
                            : (Array.isArray(step.geometry?.coordinates) && step.geometry.coordinates.length
                                ? [step.geometry.coordinates[0][1], step.geometry.coordinates[0][0]]
                                : null);
                        let instruction = step.maneuver?.instruction;
                        if (!instruction) {
                            if (mType === 'depart') instruction = 'Head on ' + rName;
                            else if (mType === 'arrive') instruction = 'Arrive at destination';
                            else instruction = `${mType.replace('_', ' ')} ${mMod} onto ${rName}`.replace(/\s+/g, ' ').trim();
                        }
                        steps.push({
                            instruction,
                            type: mType,
                            modifier: mMod,
                            roadName: rName,
                            distance_m: step.distance,
                            duration_s: step.duration,
                            location: maneuverLoc
                        });
                    }
                }
                return {
                    source: 'osrm_online',
                    mode,
                    distance_m: route.distance,
                    duration_s: route.duration,
                    coordinates,
                    steps,
                    routeId: `${route.distance}|${route.duration}|${coordinates.length}`
                };
            });

            const primary = parsedRoutes[0];
            if (!primary || primary.coordinates.length < 2) {
                return { success: false, error: 'Routing service returned unusable geometry.' };
            }
            return {
                success: true,
                source: primary.source,
                mode,
                distance_m: primary.distance_m,
                duration_s: primary.duration_s,
                coordinates: primary.coordinates,
                steps: primary.steps,
                routes: parsedRoutes
            };
        } catch (e) {
            return { success: false, error: e.name === 'AbortError' ? 'Route request timed out.' : e.message };
        } finally {
            clearTimeout(timeout);
        }
    }

    routeOffline(startLat, startLon, endLat, endLon, localMap, mode = 'driving') {
        const roads = localMap.data.roads;
        const origin = localMap.data.origin;
        const metersPerDegree = localMap.metersPerDegree;
        const lonScale = localMap.lonScale;
        const assumedSpeedMps = mode === 'walking' ? 1.35 : 8.33;

        const startENU = [(startLon - origin.lon) * lonScale, (startLat - origin.lat) * metersPerDegree];
        const endENU = [(endLon - origin.lon) * lonScale, (endLat - origin.lat) * metersPerDegree];

        const createNode = () => ({ x: 0, y: 0, neighbors: [] });
        const grow = (nodes, count) => {
            for (let i = 0; i < count; i++) nodes.push(createNode());
        };

        const metric = {
            cellSize: 18.0,
            cells: new Map(),
            add(id, nodes) {
                const key = `${Math.floor(nodes[id].x / this.cellSize)}:${Math.floor(nodes[id].y / this.cellSize)}`;
                let bucket = this.cells.get(key);
                if (!bucket) this.cells.set(key, bucket = []);
                bucket.push(id);
            },
            find(x, y, nodes) {
                const cx = Math.floor(x / this.cellSize);
                const cy = Math.floor(y / this.cellSize);
                let best = -1;
                let bestSq = this.cellSize * this.cellSize;
                for (let gx = cx - 1; gx <= cx + 1; gx++) {
                    for (let gy = cy - 1; gy <= cy + 1; gy++) {
                        const bucket = this.cells.get(`${gx}:${gy}`);
                        if (!bucket) continue;
                        for (const id of bucket) {
                            const dx = nodes[id].x - x, dy = nodes[id].y - y;
                            const sq = dx * dx + dy * dy;
                            if (sq <= bestSq) { bestSq = sq; best = id; }
                        }
                    }
                }
                return best;
            }
        };

        const snapDist = 18.0;
        const nodes = [];
        let nodeCount = 0;

        function getOrCreateNode(x, y) {
            const existing = metric.find(x, y, nodes);
            if (existing >= 0) return existing;
            if (nodeCount >= nodes.length) grow(nodes, Math.max(256, nodes.length));
            const id = nodeCount++;
            nodes[id].x = x;
            nodes[id].y = y;
            nodes[id].neighbors.length = 0;
            metric.add(id, nodes);
            return id;
        }

        for (const road of roads) {
            if (!road.points || road.points.length < 2) continue;
            if (road.access === 'no' || road.access === 'private') continue;
            if (mode === 'walking' && road.foot === 'no') continue;
            if (mode !== 'walking' && road.motor_vehicle === 'no') continue;
            const speed = Number.isFinite(road.speed_limit) && road.speed_limit > 0 ? road.speed_limit / 3.6 : assumedSpeedMps;
            let prevNodeId = getOrCreateNode(road.points[0][0], road.points[0][1]);
            for (let i = 1; i < road.points.length; i++) {
                const currNodeId = getOrCreateNode(road.points[i][0], road.points[i][1]);
                if (currNodeId !== prevNodeId) {
                    const dist = Math.hypot(nodes[currNodeId].x - nodes[prevNodeId].x, nodes[currNodeId].y - nodes[prevNodeId].y);
                    const forward = { id: currNodeId, dist, roadName: road.name, speed };
                    nodes[prevNodeId].neighbors.push(forward);
                    if (mode === 'walking' || !road.one_way) nodes[currNodeId].neighbors.push({ ...forward, id: prevNodeId });
                }
                prevNodeId = currNodeId;
            }
        }

        const builtNodes = nodes.length;

        if (nodes.length < 2) {
            return { success: false, error: 'Insufficient local road vertices to compute offline route.' };
        }

        let startNode = -1, endNode = -1;
        let minStartDist = Infinity, minEndDist = Infinity;

        for (let i = 0; i < builtNodes; i++) {
            const n = nodes[i];
            const dStart = Math.hypot(n.x - startENU[0], n.y - startENU[1]);
            const dEnd = Math.hypot(n.x - endENU[0], n.y - endENU[1]);
            if (dStart < minStartDist) { minStartDist = dStart; startNode = i; }
            if (dEnd < minEndDist) { minEndDist = dEnd; endNode = i; }
        }

        if (minStartDist > 850 || minEndDist > 850) {
            return { success: false, error: 'Offline routing covers downloaded regions only. Download this area first.' };
        }

        if (startNode === endNode) {
            return { success: false, error: 'No connected local road path between these points.' };
        }

        const openSet = new Set([startNode]);
        const cameFrom = new Map();
        const cameFromEdge = new Map();
        const gScore = new Map([[startNode, 0]]);
        const fScore = new Map([[startNode, Math.hypot(nodes[startNode].x - nodes[endNode].x, nodes[startNode].y - nodes[endNode].y)]]);
        let iterations = 0;
        const maxIterations = 24000;

        while (openSet.size > 0 && iterations++ < maxIterations) {
            let current = -1;
            let lowestF = Infinity;
            for (const nodeId of openSet) {
                if ((fScore.get(nodeId) ?? Infinity) < lowestF) {
                    lowestF = fScore.get(nodeId);
                    current = nodeId;
                }
            }

            if (current === endNode) {
                const pathNodeIds = [current];
                let walker = current;
                while (cameFrom.has(walker)) {
                    walker = cameFrom.get(walker);
                    pathNodeIds.unshift(walker);
                }

                const arrive = pathNodeIds[pathNodeIds.length - 1];
                if (!gScore.has(arrive)) return { success: false, error: 'No connected local road path between these points.' };
                const pathEdges = [];
                for (let i = 1; i < pathNodeIds.length; i++) {
                    const edge = nodes[pathNodeIds[i - 1]].neighbors.find(n => n.id === pathNodeIds[i]);
                    pathEdges.push(edge || null);
                }

                const coords = [[startLat, startLon]];
                let totalDist = minStartDist;

                for (const id of pathNodeIds) {
                    const n = nodes[id];
                    coords.push([origin.lat + n.y / metersPerDegree, origin.lon + n.x / lonScale]);
                }
                coords.push([endLat, endLon]);
                totalDist += gScore.get(arrive) + minEndDist;

                const steps = [{
                    instruction: 'Head along the local road network',
                    type: 'depart',
                    modifier: '',
                    distance_m: Math.max(0, totalDist),
                    duration_s: Math.round(totalDist / assumedSpeedMps),
                    location: coords[0]
                }];
                let lastRoad = '';
                let pendingEdge = null;
                for (let i = 1; i < pathEdges.length; i++) {
                    const edge = pathEdges[i];
                    if (!edge || !edge.roadName) continue;
                    if (edge.roadName === lastRoad && pendingEdge) {
                        pendingEdge.distance_m += edge.dist;
                        pendingEdge.duration_s = Math.round(pendingEdge.distance_m / assumedSpeedMps);
                        continue;
                    }
                    lastRoad = edge.roadName;
                    pendingEdge = {
                        instruction: `Continue on ${edge.roadName}`,
                        type: 'continue',
                        modifier: 'straight',
                        roadName: edge.roadName,
                        distance_m: edge.dist,
                        duration_s: Math.round(edge.dist / assumedSpeedMps),
                        location: coords[i + 1]
                    };
                    steps.push(pendingEdge);
                }
                steps.push({
                    instruction: 'Arrive at destination',
                    type: 'arrive',
                    modifier: '',
                    distance_m: minEndDist,
                    duration_s: Math.round(minEndDist / assumedSpeedMps),
                    location: [endLat, endLon]
                });

                const routeObj = {
                    source: 'local_astar',
                    mode,
                    distance_m: Math.round(totalDist),
                    duration_s: Math.max(15, Math.round(totalDist / assumedSpeedMps)),
                    coordinates: coords,
                    steps,
                    routeId: `local|${Math.round(totalDist)}|${pathNodeIds.length}`
                };
                return { success: true, ...routeObj, routes: [routeObj] };
            }

            openSet.delete(current);
            const currNode = nodes[current];
            for (const neighbor of currNode.neighbors) {
                const neighborId = neighbor.id;
                const tentativeG = gScore.get(current) + neighbor.dist;
                if (!gScore.has(neighborId) || tentativeG < gScore.get(neighborId)) {
                    cameFrom.set(neighborId, current);
                    cameFromEdge.set(neighborId, neighbor);
                    gScore.set(neighborId, tentativeG);
                    const h = Math.hypot(nodes[neighborId].x - nodes[endNode].x, nodes[neighborId].y - nodes[endNode].y);
                    fScore.set(neighborId, tentativeG + h);
                    openSet.add(neighborId);
                }
            }
        }

        return {
            success: false,
            error: 'No connected path found within the downloaded local road network.'
        };
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { NavigatorsRouter, geoMeters };
} else if (typeof window !== 'undefined') {
    window.NavigatorsRouter = NavigatorsRouter;
    window.geoMeters = geoMeters;
}
