import * as turf from '@turf/turf'
import type { Feature, Polygon, MultiPolygon, Position } from 'geojson'

export type Coord = [number, number]
export type PF = Feature<Polygon | MultiPolygon>

const EARTH_R = 6378137

/** Flat local metre frame around an origin (accurate enough at plot scale). */
export function makeLocal(origin: Position) {
  const kx = (Math.PI / 180) * EARTH_R * Math.cos((origin[1] * Math.PI) / 180)
  const ky = (Math.PI / 180) * EARTH_R
  return {
    toXY: (c: Position): [number, number] => [
      (c[0] - origin[0]) * kx,
      (c[1] - origin[1]) * ky,
    ],
    toLL: (x: number, y: number): Coord => [origin[0] + x / kx, origin[1] + y / ky],
  }
}
export type Local = ReturnType<typeof makeLocal>

export function rect(local: Local, pts: [number, number][]): Feature<Polygon> {
  const ring: Coord[] = pts.map(([x, y]) => local.toLL(x, y))
  ring.push(ring[0])
  return turf.polygon([ring])
}

export function polygonsOf(f: PF): Feature<Polygon>[] {
  const g = f.geometry
  if (g.type === 'Polygon') return [turf.polygon(g.coordinates)]
  return g.coordinates.map((c) => turf.polygon(c))
}

export function fromPolygons(list: Feature<Polygon>[]): PF | null {
  if (list.length === 0) return null
  if (list.length === 1) return list[0]
  return turf.multiPolygon(list.map((p) => p.geometry.coordinates))
}

export function areaOf(f: PF | null): number {
  return f ? turf.area(f) : 0
}

export function largestPart(f: PF): PF {
  const parts = polygonsOf(f)
  if (parts.length <= 1) return f
  return parts.reduce((best, p) => (turf.area(p) > turf.area(best) ? p : best))
}

export function dropSmall(f: PF | null, minAreaM2: number): PF | null {
  if (!f) return null
  return fromPolygons(polygonsOf(f).filter((p) => turf.area(p) >= minAreaM2))
}

/** Buffer in metres; returns null when nothing is left or the op fails. */
export function bufferM(f: PF, metres: number): PF | null {
  try {
    const r = turf.buffer(f, metres, { units: 'meters' }) as unknown as PF | undefined
    return r && r.geometry ? r : null
  } catch {
    return null
  }
}

export function diff(a: PF, b: PF): PF | null {
  try {
    return (turf.difference(turf.featureCollection([a, b])) as unknown as PF | null) ?? null
  } catch {
    return null
  }
}

export function inter(a: PF, b: PF): PF | null {
  try {
    return (turf.intersect(turf.featureCollection([a, b])) as unknown as PF | null) ?? null
  } catch {
    return null
  }
}

/** Removes slivers/spikes thinner than ~0.5 m and parts smaller than minAreaM2. */
export function tidy(f: PF | null, minAreaM2 = 25): PF | null {
  if (!f) return null
  let g: PF = f
  const shrunk = bufferM(f, -0.25)
  if (shrunk) {
    const grown = bufferM(shrunk, 0.25)
    if (grown) g = grown
  }
  return dropSmall(g, minAreaM2)
}

/** Share (0..1) of `part` that lies inside `env`. */
export function coveredFraction(part: PF, env: PF | null): number {
  const a = turf.area(part)
  if (!env || a <= 0) return 0
  const i = inter(part, env)
  return i ? Math.min(1, turf.area(i) / a) : 0
}

export type RoadFrame = {
  edgeIndex: number
  /** Distance in metres from the road edge line, positive towards the plot interior. */
  dist: (c: Position) => number
  /** Region at least `offsetM` metres from the road edge line, on the plot side. */
  halfPlane: (offsetM: number) => PF
}

export function makeRoadFrame(coords: Coord[], edgeIndex: number): RoadFrame | null {
  const n = coords.length
  if (n < 3 || edgeIndex < 0 || edgeIndex >= n) return null
  const local = makeLocal(coords[edgeIndex])
  const pts = coords.map((c) => local.toXY(c))

  let twiceArea = 0
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % n]
    twiceArea += x1 * y2 - x2 * y1
  }
  const sign = twiceArea >= 0 ? 1 : -1 // CCW ring: interior is on the left

  const [bx, by] = pts[(edgeIndex + 1) % n]
  const len = Math.hypot(bx, by)
  if (len < 1e-6) return null
  const ux = bx / len
  const uy = by / len
  const nx = -uy * sign
  const ny = ux * sign

  const dist = (c: Position): number => {
    const [x, y] = local.toXY(c)
    return x * nx + y * ny
  }

  const halfPlane = (offsetM: number): PF => {
    const big = 2000
    return rect(local, [
      [-ux * big + nx * offsetM, -uy * big + ny * offsetM],
      [ux * big + nx * offsetM, uy * big + ny * offsetM],
      [ux * big + nx * big, uy * big + ny * big],
      [-ux * big + nx * big, -uy * big + ny * big],
    ])
  }

  return { edgeIndex, dist, halfPlane }
}