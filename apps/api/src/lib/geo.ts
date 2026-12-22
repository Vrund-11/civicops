export interface LatLng {
  lat: number;
  lng: number;
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface GeometryBounds extends BoundingBox {
  centroidLat: number;
  centroidLng: number;
}

const EARTH_RADIUS_KM = 6371.0088;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  return haversineDistanceKm(lat1, lng1, lat2, lng2) * 1000;
}

export function computeBoundingBox(
  lat: number,
  lng: number,
  radiusMeters: number,
): BoundingBox {
  const deltaLat = radiusMeters / 111320;
  const cosLat = Math.max(0.01, Math.abs(Math.cos(toRadians(lat))));
  const deltaLng = radiusMeters / (111320 * cosLat);
  return {
    minLat: Math.max(-90, lat - deltaLat),
    maxLat: Math.min(90, lat + deltaLat),
    minLng: Math.max(-180, lng - deltaLng),
    maxLng: Math.min(180, lng + deltaLng),
  };
}

export function isPointInBbox(lat: number, lng: number, bbox: BoundingBox): boolean {
  return (
    lat >= bbox.minLat && lat <= bbox.maxLat && lng >= bbox.minLng && lng <= bbox.maxLng
  );
}

/**
 * Ray-casting point-in-ring test.
 * Ring coordinates follow GeoJSON order: [longitude, latitude].
 */
export function isPointInRing(
  lat: number,
  lng: number,
  ring: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const pi = ring[i];
    const pj = ring[j];
    if (!pi || !pj) continue;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];

    const intersects =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function isCoordPair(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  );
}

function parseRing(value: unknown): Array<[number, number]> | null {
  if (!Array.isArray(value)) return null;
  const ring: Array<[number, number]> = [];
  for (const pt of value) {
    if (!isCoordPair(pt)) return null;
    ring.push([pt[0], pt[1]]);
  }
  return ring.length >= 3 ? ring : null;
}

function isPointInPolygonRings(
  lat: number,
  lng: number,
  rings: unknown,
): boolean {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  const outer = parseRing(rings[0]);
  if (!outer || !isPointInRing(lat, lng, outer)) return false;
  // Check interior holes
  for (let h = 1; h < rings.length; h++) {
    const hole = parseRing(rings[h]);
    if (hole && isPointInRing(lat, lng, hole)) return false;
  }
  return true;
}

export function isPointInGeometry(
  lat: number,
  lng: number,
  geometry: Record<string, unknown>,
  bbox: BoundingBox,
): boolean {
  if (!isPointInBbox(lat, lng, bbox)) return false;

  const type = geometry.type;
  const coords = geometry.coordinates;

  if (type === 'Polygon') {
    return isPointInPolygonRings(lat, lng, coords);
  }
  if (type === 'MultiPolygon' && Array.isArray(coords)) {
    return coords.some((poly) => isPointInPolygonRings(lat, lng, poly));
  }
  // Fallback for bbox objects or non-polygon geometry
  return true;
}

export function extractGeometryBounds(
  geometry: Record<string, unknown>,
  fallback?: GeometryBounds,
): GeometryBounds | null {
  const points: Array<[number, number]> = [];
  const collectRing = (ring: unknown) => {
    const parsed = parseRing(ring);
    if (parsed) {
      for (const pt of parsed) points.push(pt);
    }
  };

  if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
    if (geometry.coordinates[0]) collectRing(geometry.coordinates[0]);
  } else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly) && poly[0]) collectRing(poly[0]);
    }
  } else if (
    typeof geometry.minLat === 'number' &&
    typeof geometry.maxLat === 'number' &&
    typeof geometry.minLng === 'number' &&
    typeof geometry.maxLng === 'number'
  ) {
    return {
      minLat: geometry.minLat,
      maxLat: geometry.maxLat,
      minLng: geometry.minLng,
      maxLng: geometry.maxLng,
      centroidLat: (geometry.minLat + geometry.maxLat) / 2,
      centroidLng: (geometry.minLng + geometry.maxLng) / 2,
    };
  }

  if (points.length === 0) {
    return fallback ?? null;
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let sumLat = 0;
  let sumLng = 0;

  for (const [lng, lat] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    sumLat += lat;
    sumLng += lng;
  }

  if (minLat < -90 || maxLat > 90 || minLng < -180 || maxLng > 180) {
    return null;
  }

  return {
    minLat,
    maxLat,
    minLng,
    maxLng,
    centroidLat: sumLat / points.length,
    centroidLng: sumLng / points.length,
  };
}
