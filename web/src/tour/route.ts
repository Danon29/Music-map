type Point = { lat: number; lon: number }

const EARTH_RADIUS_KM = 6371
const rad = (deg: number) => (deg * Math.PI) / 180

/** Great-circle distance in kilometres. */
export function distanceKm(a: Point, b: Point) {
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Length of the route through the points in the given order. */
export function routeKm(points: Point[]) {
  let km = 0
  for (let i = 1; i < points.length; i++) km += distanceKm(points[i - 1], points[i])
  return km
}

/**
 * Orders the points into a short one-way route: nearest neighbour from the
 * westernmost point, then 2-opt until no reversal makes it shorter. The start
 * stays fixed; the route does not return to it.
 */
export function shortRoute<T extends Point>(points: T[]): T[] {
  if (points.length < 3) return [...points].sort((a, b) => west(a) - west(b))

  const left = [...points]
  let start = 0
  for (let i = 1; i < left.length; i++) if (west(left[i]) < west(left[start])) start = i
  const route = left.splice(start, 1)
  while (left.length > 0) {
    const last = route[route.length - 1]
    let nearest = 0
    for (let i = 1; i < left.length; i++) {
      if (distanceKm(last, left[i]) < distanceKm(last, left[nearest])) nearest = i
    }
    route.push(...left.splice(nearest, 1))
  }

  const n = route.length
  let improved = true
  while (improved) {
    improved = false
    for (let i = 1; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        // Reversing route[i..j] replaces the legs on both sides of the piece.
        // The route is open, so a piece that reaches the end has one leg only.
        const before = distanceKm(route[i - 1], route[i]) + (j + 1 < n ? distanceKm(route[j], route[j + 1]) : 0)
        const after = distanceKm(route[i - 1], route[j]) + (j + 1 < n ? distanceKm(route[i], route[j + 1]) : 0)
        if (after < before - 1e-6) {
          route.splice(i, j - i + 1, ...route.slice(i, j + 1).reverse())
          improved = true
        }
      }
    }
  }
  return route
}

/**
 * Longitude for finding the westernmost point. Chukotka lies beyond the 180th
 * meridian and has negative longitudes, but it is the far east of the country.
 */
function west(p: Point) {
  return p.lon < 0 ? p.lon + 360 : p.lon
}
