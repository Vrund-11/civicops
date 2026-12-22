import { describe, expect, it } from 'vitest';
import {
  computeBoundingBox,
  extractGeometryBounds,
  haversineDistanceKm,
  haversineDistanceMeters,
  isPointInBbox,
  isPointInGeometry,
  isPointInRing,
} from '../src/lib/geo.js';

describe('geo helpers', () => {
  it('computes accurate Haversine distance', () => {
    const distKm = haversineDistanceKm(12.9716, 77.5946, 12.9816, 77.5946);
    expect(distKm).toBeCloseTo(1.112, 2);
    expect(haversineDistanceMeters(12.9716, 77.5946, 12.9716, 77.5946)).toBe(0);
  });

  it('computes bounding boxes and checks containment', () => {
    const bbox = computeBoundingBox(12.9716, 77.5946, 150);
    expect(isPointInBbox(12.9716, 77.5946, bbox)).toBe(true);
    expect(isPointInBbox(12.98, 77.5946, bbox)).toBe(false);
  });

  it('performs ray-casting point-in-polygon including holes', () => {
    const outer: Array<[number, number]> = [
      [77.5, 12.9],
      [77.6, 12.9],
      [77.6, 13.0],
      [77.5, 13.0],
      [77.5, 12.9],
    ];
    const hole: Array<[number, number]> = [
      [77.54, 12.94],
      [77.56, 12.94],
      [77.56, 12.96],
      [77.54, 12.96],
      [77.54, 12.94],
    ];

    expect(isPointInRing(12.92, 77.52, outer)).toBe(true);
    expect(isPointInRing(12.85, 77.52, outer)).toBe(false);

    const geom = { type: 'Polygon', coordinates: [outer, hole] };
    const bounds = extractGeometryBounds(geom)!;
    expect(bounds.minLat).toBeCloseTo(12.9);
    expect(bounds.maxLat).toBeCloseTo(13.0);
    expect(bounds.minLng).toBeCloseTo(77.5);
    expect(bounds.maxLng).toBeCloseTo(77.6);

    expect(isPointInGeometry(12.92, 77.52, geom, bounds)).toBe(true);
    expect(isPointInGeometry(12.95, 77.55, geom, bounds)).toBe(false); // inside hole
  });

  it('extracts bounds from bbox object fallback', () => {
    const bounds = extractGeometryBounds({
      minLat: 10,
      maxLat: 11,
      minLng: 20,
      maxLng: 21,
    });
    expect(bounds).toEqual({
      minLat: 10,
      maxLat: 11,
      minLng: 20,
      maxLng: 21,
      centroidLat: 10.5,
      centroidLng: 20.5,
    });
  });
});
