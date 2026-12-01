import { describe, expect, it } from "vitest";
import { bearingDeg, destinationPoint, fallbackRoute, haversineKm, pathLengthKm, pointAlong } from "./geo";

const A = { lat: 12.9759, lng: 77.6055 };
describe("geo", () => {
  it("haversine ~ known distance", () => {
    // 0.01 deg latitude ≈ 1.112 km
    expect(haversineKm(A, { lat: A.lat + 0.01, lng: A.lng })).toBeCloseTo(1.112, 2);
    expect(haversineKm(A, A)).toBe(0);
  });
  it("bearing cardinal directions", () => {
    expect(bearingDeg(A, { lat: A.lat + 1, lng: A.lng })).toBeCloseTo(0, 0);
    expect(bearingDeg(A, { lat: A.lat, lng: A.lng + 1 })).toBeCloseTo(90, 0);
    expect(bearingDeg(A, { lat: A.lat - 1, lng: A.lng })).toBeCloseTo(180, 0);
  });
  it("destinationPoint round-trips distance and bearing", () => {
    const p = destinationPoint(A, 45, 2);
    expect(haversineKm(A, p)).toBeCloseTo(2, 3);
    expect(bearingDeg(A, p)).toBeCloseTo(45, 0);
  });
  it("pointAlong walks a polyline and clamps at the end", () => {
    const B = destinationPoint(A, 90, 1), C = destinationPoint(B, 0, 1);
    const path = [A, B, C];
    expect(pathLengthKm(path)).toBeCloseTo(2, 2);
    const mid = pointAlong(path, 0.5);
    expect(mid.done).toBe(false);
    expect(mid.heading).toBeCloseTo(90, 0);
    const later = pointAlong(path, 1.5);
    expect(later.heading).toBeCloseTo(0, 0);
    const end = pointAlong(path, 99);
    expect(end.done).toBe(true);
    expect(end.pos).toEqual(C);
  });
  it("fallback route applies road factor", () => {
    const r = fallbackRoute(A, destinationPoint(A, 0, 2));
    expect(r.distanceKm).toBeCloseTo(2.7, 1);
    expect(r.source).toBe("fallback");
  });
});
