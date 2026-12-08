class RouteProgress {
    static index(route) {
        if (route._index && route._index.ref === route.coordinates) return route._index;
        const coords = Array.isArray(route.coordinates) ? route.coordinates : [];
        const scratch = typeof geoMeters === 'function' ? geoMeters : (a, b) => {
            const R = 6371000;
            const dLat = (b[0] - a[0]) * Math.PI / 180;
            const dLon = (b[1] - a[1]) * Math.PI / 180;
            const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
            return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
        };
        const seg = [];
        const cum = [0];
        for (let i = 1; i < coords.length; i++) {
            const len = scratch(coords[i - 1], coords[i]);
            seg.push(len);
            cum.push(cum[i - 1] + len);
        }

        const steps = Array.isArray(route.steps) ? route.steps : [];
        const total = cum[cum.length - 1] || 0;
        const maneuverAlong = [];
        let cursor = 0;
        for (const step of steps) {
            const loc = Array.isArray(step.location) ? step.location : null;
            let along = null;
            if (loc) {
                along = 0;
                let best = Infinity;
                for (let i = 0; i < seg.length; i++) {
                    const p = projectOnSegment(coords[i], coords[i + 1], loc);
                    if (p.d < best) {
                        best = p.d;
                        along = cum[i] + p.t * seg[i];
                    }
                }
                along = Math.max(cursor, along);
            }
            cursor = along === null ? cursor : along;
            maneuverAlong.push(along);
        }

        const provisional = [];
        for (let i = 0; i < steps.length; i++) {
            const next = maneuverAlong[i + 1];
            if (next !== null && next !== undefined && maneuverAlong[i] !== null) {
                provisional.push(Math.max(0, next - maneuverAlong[i]));
            }
        }
        const maneuverUnit = provisional.length ? median(provisional) : 0;
        let prev = 0;
        for (let i = 0; i < steps.length; i++) {
            if (maneuverAlong[i] === null) maneuverAlong[i] = Math.min(total, prev + maneuverUnit);
            prev = maneuverAlong[i];
        }
        for (let i = 1; i < maneuverAlong.length; i++) {
            if (maneuverAlong[i] < maneuverAlong[i - 1]) maneuverAlong[i] = maneuverAlong[i - 1];
        }

        const stepDurations = steps.map(s => (Number.isFinite(s.duration_s) && s.duration_s >= 0 ? s.duration_s : 0));
        const rawSum = stepDurations.reduce((a, b) => a + b, 0);
        const routeDuration = Number.isFinite(route.duration_s) && route.duration_s > 0 ? route.duration_s : rawSum;
        const maneuverDuration = steps.map((s, i) => {
            if (rawSum > 0) {
                return (stepDurations[i] / rawSum) * routeDuration;
            }
            const from = maneuverAlong[i] ?? 0;
            const to = i + 1 < maneuverAlong.length ? maneuverAlong[i + 1] : total;
            return total > 0 ? routeDuration * (Math.max(0, to - from) / total) : 0;
        });

        const index = {
            ref: coords,
            coords,
            seg,
            cum,
            total,
            totalDuration: routeDuration,
            maneuverAlong,
            maneuverDuration,
            stepDurations
        };
        route._index = index;
        return index;
    }

    static validAppearance(appearance, coordCount) {
        if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)) return false;
        const segLimit = Math.max(1, (coordCount || 2) - 1);
        return Number.isFinite(appearance.lat) &&
            Number.isFinite(appearance.lon) &&
            Number.isFinite(appearance.along) &&
            appearance.along >= 0 &&
            Number.isInteger(appearance.seg) &&
            appearance.seg >= 0 &&
            appearance.seg < segLimit &&
            Array.isArray(appearance.snapped) &&
            appearance.snapped.length === 2 &&
            Number.isFinite(appearance.snapped[0]) &&
            Number.isFinite(appearance.snapped[1]);
    }

    static project(index, point, headingRad, candidates) {
        const { coords, seg, cum } = index;
        let best = null;
        for (const i of candidates) {
            if (i < 0 || i >= seg.length) continue;
            const p = projectOnSegment(coords[i], coords[i + 1], point);
            if (p.d > 120) continue;
            let penalty = 0;
            if (Number.isFinite(headingRad) && !pReverseAligned(coords[i], coords[i + 1], headingRad)) penalty = 40;
            const score = p.d + penalty - (best && i === best.seg ? 5 : 0);
            if (!best || score < best.score) {
                best = { seg: i, d: p.d, along: cum[i] + p.t * seg[i], score, point: p.point };
            }
        }
        return best;
    }

    static candidates(index, appearance, point) {
        const last = appearance && Number.isInteger(appearance.seg) ? appearance.seg : null;
        const list = [];
        if (last !== null) {
            for (let i = last - 4; i <= last + 8; i++) list.push(i);
        } else {
            const coords = index.coords;
            let count = 0;
            for (let i = 0; i < coords.length - 1; i++) {
                const near = coords[i];
                if (Math.abs(near[0] - point[0]) > 0.02 || Math.abs(near[1] - point[1]) > 0.02) continue;
                for (let j = i - 3; j <= i + 6; j++) if (j >= 0 && j < coords.length - 1) list.push(j);
                if (++count >= 4) break;
            }
            if (!list.length) for (let j = 0; j < Math.min(40, coords.length - 1); j++) list.push(j);
        }
        return list;
    }

    static nextManeuver(index, along) {
        const list = index.maneuverAlong;
        let i = 0;
        while (i < list.length && list[i] <= along + 2) i++;
        return i;
    }

    static advance(index, appearance, sample, options = {}) {
        if (!index || !sample || !Number.isFinite(sample.lat) || !Number.isFinite(sample.lon)) {
            return appearance ? { appearance, offRoute: false, offDistance: Infinity } : null;
        }
        const canAdvance = options.canAdvance !== undefined ? Boolean(options.canAdvance) : Boolean(options.reliable);
        const drMode = Boolean(options.drMode);
        const teleported = Boolean(options.teleported);
        const tolerance = Math.max(15, Number.isFinite(sample.positionError) ? sample.positionError : 0);
        const point = [sample.lat, sample.lon];
        const cands = RouteProgress.candidates(index, appearance, point);
        let proj = RouteProgress.project(index, point, sample.heading, cands);
        if (!proj) proj = RouteProgress.project(index, point, null, rangeOf(index.coords.length - 1));
        if (!proj) return appearance ? { appearance, offRoute: true, offDistance: Infinity } : null;

        if (appearance && !teleported) {
            const delta = proj.along - appearance.along;
            const speed = Number.isFinite(sample.speed) && sample.speed >= 0 ? sample.speed : 0;
            const dtSec = Number.isFinite(sample.dtSec) && sample.dtSec > 0 ? Math.min(30, sample.dtSec) : 3.0;
            const maxJump = drMode
                ? Math.max(30, speed * Math.min(4.0, Math.max(2.5, dtSec)))
                : Math.max(80, speed * Math.max(3.0, dtSec * 1.5));
            const maxBack = drMode ? -8 : -60;
            if (delta < maxBack || delta > maxJump) {
                proj = { ...proj, along: appearance.along, seg: appearance.seg, point: appearance.snapped };
            }
        }

        const offRoute = proj.d > tolerance;
        const clampedAlong = Math.max(0, Math.min(index.total, proj.along));
        const next = {
            lat: sample.lat,
            lon: sample.lon,
            snapped: proj.point,
            along: clampedAlong,
            offset: proj.d,
            seg: proj.seg,
            offRoute
        };
        return { appearance: canAdvance || !appearance ? next : appearance, offRoute, offDistance: proj.d };
    }

    static summary(index, appearance, mode) {
        const along = appearance && Number.isFinite(appearance.along) ? appearance.along : 0;
        const remaining = Math.max(0, index.total - along);
        const maneuverIdx = RouteProgress.nextManeuver(index, along);
        const distToManeuver = maneuverIdx < index.maneuverAlong.length
            ? Math.max(0, index.maneuverAlong[maneuverIdx] - along)
            : remaining;

        let remainingDuration = 0;
        if (remaining > 0 && index.total > 0) {
            const durations = index.maneuverDuration;
            if (durations.length > 0 && index.totalDuration > 0) {
                const activeIdx = Math.max(0, Math.min(durations.length - 1, maneuverIdx - 1));
                const segStart = index.maneuverAlong[activeIdx] ?? 0;
                const segEnd = activeIdx + 1 < index.maneuverAlong.length ? index.maneuverAlong[activeIdx + 1] : index.total;
                const segSpan = Math.max(0, segEnd - segStart);
                const frac = segSpan > 0 ? Math.max(0, Math.min(1, (segEnd - along) / segSpan)) : 0;
                remainingDuration += (durations[activeIdx] || 0) * frac;
                for (let i = activeIdx + 1; i < durations.length; i++) {
                    remainingDuration += durations[i] || 0;
                }
                if (remainingDuration <= 0) {
                    remainingDuration = index.totalDuration * (remaining / index.total);
                }
            } else {
                const fallbackSpeed = mode === 'walking' ? 1.35 : 8.33;
                remainingDuration = remaining / fallbackSpeed;
            }
        }

        return { remaining, maneuverIdx, distToManeuver, remainingDuration };
    }
}

function median(values) {
    const arr = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!arr.length) return 0;
    return arr[Math.floor(arr.length / 2)];
}

function rangeOf(count) {
    const list = [];
    for (let i = 0; i < count; i++) list.push(i);
    return list;
}

function projectOnSegment(a, b, p) {
    const rLat = 111320;
    const rLon = rLat * Math.cos((a[0] + b[0]) * Math.PI / 360);
    const bx = (b[0] - a[0]) * rLat;
    const by = (b[1] - a[1]) * rLon;
    const px = (p[0] - a[0]) * rLat;
    const py = (p[1] - a[1]) * rLon;
    const lenSq = bx * bx + by * by;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / lenSq)) : 0;
    const qx = bx * t;
    const qy = by * t;
    return {
        t,
        d: Math.hypot(px - qx, py - qy),
        point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    };
}

function pReverseAligned(a, b, headingRad) {
    const rLat = 111320;
    const rLon = rLat * Math.cos((a[0] + b[0]) * Math.PI / 360);
    const bx = (b[1] - a[1]) * rLon;
    const by = (b[0] - a[0]) * rLat;
    if (bx === 0 && by === 0) return true;
    const sx = Math.sin(headingRad);
    const sy = Math.cos(headingRad);
    return (bx * sx + by * sy) / Math.hypot(bx, by) > 0.2;
}

class VoiceCoach {
    constructor() {
        this.lastKey = '';
        this.lastTime = 0;
    }

    reset() {
        this.lastKey = '';
        this.lastTime = 0;
    }

    reminderDistance(distance, speedMps, mode) {
        const speed = Number.isFinite(speedMps) && speedMps > 0.5 ? speedMps : (mode === 'walking' ? 1.3 : 12);
        const meters = speed * 9;
        const options = [1000, 700, 500, 300, 200, 150, 100, 60, 30];
        let choice = options[options.length - 1];
        for (const option of options) if (option <= meters) choice = option;
        return Math.min(choice, distance);
    }

    select(payload, now) {
        if (!payload) return null;
        const candidates = [
            { item: payload.off, cooldown: 1500 },
            { item: payload.final, cooldown: 1500 },
            { item: payload.instruction, cooldown: 4000 },
            { item: payload.near, cooldown: 4000 }
        ];
        for (const { item, cooldown } of candidates) {
            if (item && item.phrase && item.key !== this.lastKey && (this.lastTime === 0 || now - this.lastTime >= cooldown)) {
                this.lastKey = item.key;
                this.lastTime = now;
                return item.phrase;
            }
        }
        return null;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { RouteProgress, VoiceCoach, projectOnSegment, pReverseAligned };
} else if (typeof window !== 'undefined') {
    window.RouteProgress = RouteProgress;
    window.VoiceCoach = VoiceCoach;
}
