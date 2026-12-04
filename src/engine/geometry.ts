
import * as turf from '@turf/turf'
import type { Feature, Polygon } from 'geojson'

export type PlotCoordinate = [number, number]

export interface PlotValidationResult {
  isValid: boolean
  errors: string[]
  polygon: Feature<Polygon> | null
  areaM2: number | null
  perimeterM: number | null
}

const samePoint = (
  a: PlotCoordinate,
  b: PlotCoordinate,
): boolean =>
  Math.abs(a[0] - b[0]) < 1e-10 &&
  Math.abs(a[1] - b[1]) < 1e-10

export function validatePlotCoordinates(
  coordinates: PlotCoordinate[],
): PlotValidationResult {
  const errors: string[] = []

  const invalidResult = (): PlotValidationResult => ({
    isValid: false,
    errors,
    polygon: null,
    areaM2: null,
    perimeterM: null,
  })

  if (coordinates.length < 3) {
    errors.push('A plot requires at least three boundary points.')
    return invalidResult()
  }

  for (const [index, point] of coordinates.entries()) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !Number.isFinite(point[0]) ||
      !Number.isFinite(point[1])
    ) {
      errors.push(`Boundary point ${index + 1} has invalid coordinates.`)
      continue
    }

    const [longitude, latitude] = point

    if (
      longitude < -180 ||
      longitude > 180 ||
      latitude < -90 ||
      latitude > 90
    ) {
      errors.push(
        `Boundary point ${index + 1} is outside geographic limits.`,
      )
    }
  }

  if (errors.length > 0) return invalidResult()

  for (let i = 0; i < coordinates.length; i++) {
    const next = (i + 1) % coordinates.length

    if (samePoint(coordinates[i], coordinates[next])) {
      errors.push(
        `Boundary points ${i + 1} and ${next + 1} are identical.`,
      )
    }
  }

  for (let i = 0; i < coordinates.length; i++) {
    for (let j = i + 1; j < coordinates.length; j++) {
      if (samePoint(coordinates[i], coordinates[j])) {
        errors.push(
          `Boundary point ${j + 1} repeats point ${i + 1}. Each corner must be unique.`,
        )
      }
    }
  }

  if (errors.length > 0) return invalidResult()

  const ring = [...coordinates, coordinates[0]]

  let polygon: Feature<Polygon>

  try {
    polygon = turf.polygon([ring])
  } catch {
    errors.push('The boundary could not be constructed as a polygon.')
    return invalidResult()
  }

  try {
    const intersections = turf.kinks(polygon)

    if (intersections.features.length > 0) {
      errors.push(
        'The boundary crosses or intersects itself. Redraw it without crossing edges.',
      )
    }
  } catch {
    errors.push(
      'The boundary could not be checked for self-intersections.',
    )
  }

  if (errors.length > 0) return invalidResult()

  const areaM2 = turf.area(polygon)

  const perimeterM = turf.length(turf.lineString(ring), {
    units: 'meters',
  })

  if (!Number.isFinite(areaM2) || areaM2 <= 0) {
    errors.push('The plot has zero or invalid area.')
  }

  if (!Number.isFinite(perimeterM) || perimeterM <= 0) {
    errors.push('The plot has an invalid perimeter.')
  }

  if (errors.length > 0) return invalidResult()

  return {
    isValid: true,
    errors: [],
    polygon,
    areaM2,
    perimeterM,
  }
}
