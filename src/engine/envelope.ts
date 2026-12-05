import * as turf from '@turf/turf'
import type { Feature, Polygon } from 'geojson'
import { diff, makeLocal, rect, tidy, type Coord, type PF } from './geo'

export type EnvelopeStatus = 'calculated' | 'no_buildable_area' | 'invalid_input'

export type EnvelopeResult = {
  status: EnvelopeStatus
  polygon: PF | null
  areaM2: number
  siteAreaM2: number
  warnings: string[]
}

/**
 * Subtracts a flat-ended strip along every plot edge, each with its own setback.
 * edgeSetbacksM[i] is the setback for the edge from coords[i] to coords[i+1].
 * Strips are extended by their own width past each end so obtuse corners are
 * cut cleanly; this slightly over-cuts reflex corners, which is conservative.
 */
export function calculateEnvelope(
  plot: Feature<Polygon>,
  coords: Coord[],
  edgeSetbacksM: number[],
): EnvelopeResult {
  const siteAreaM2 = turf.area(plot)
  const warnings: string[] = []
  const n = coords.length

  const fail = (status: EnvelopeStatus, message: string): EnvelopeResult => {
    warnings.push(message)
    return { status, polygon: null, areaM2: 0, siteAreaM2, warnings }
  }

  if (
    n < 3 ||
    edgeSetbacksM.length !== n ||
    edgeSetbacksM.some((d) => !Number.isFinite(d) || d < 0)
  ) {
    return fail('invalid_input', 'Invalid plot or setback values.')
  }

  const local = makeLocal(turf.centroid(plot).geometry.coordinates)
  let current: PF | null = plot

  for (let i = 0; i < n && current; i++) {
    const d = edgeSetbacksM[i]
    if (d <= 0) continue
    const [ax, ay] = local.toXY(coords[i])
    const [bx, by] = local.toXY(coords[(i + 1) % n])
    const len = Math.hypot(bx - ax, by - ay)
    if (len < 1e-6) continue
    const ux = (bx - ax) / len
    const uy = (by - ay) / len
    const nx = -uy
    const ny = ux
    const strip = rect(local, [
      [ax - ux * d + nx * d, ay - uy * d + ny * d],
      [bx + ux * d + nx * d, by + uy * d + ny * d],
      [bx + ux * d - nx * d, by + uy * d - ny * d],
      [ax - ux * d - nx * d, ay - uy * d - ny * d],
    ])
    current = diff(current, strip)
  }

  const cleaned = tidy(current)
  if (!cleaned) {
    return fail('no_buildable_area', 'The setbacks leave no buildable area on this plot.')
  }
  const areaM2 = turf.area(cleaned)
  if (!Number.isFinite(areaM2) || areaM2 < 25) {
    return fail('no_buildable_area', 'The setbacks leave no usable buildable area.')
  }
  return { status: 'calculated', polygon: cleaned, areaM2, siteAreaM2, warnings }
}

/** Setback per edge: the road edge gets roadM, every other edge gets sideM (never below minM). */
export function edgeSetbacks(
  n: number,
  roadEdge: number | null,
  sideM: number,
  roadM: number,
  minM = 0,
): number[] {
  return Array.from({ length: n }, (_, i) =>
    Math.max(minM, i === roadEdge ? roadM : sideM),
  )
}