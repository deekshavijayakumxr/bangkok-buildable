
import * as turf from '@turf/turf'
import type { Feature, Polygon, MultiPolygon } from 'geojson'

// --------------------------------------------------
// 1. TYPES
// --------------------------------------------------

export type EnvelopeInput = {
  plot: Feature<Polygon>
  coordinates: [number, number][]
  roadFacingEdge: number | null

  // All distances are in metres.
  uniformSetbackM: number
  roadSetbackM: number
}

export type EnvelopeStatus =
  | 'calculated'
  | 'no_buildable_area'
  | 'invalid_input'

export type EnvelopeResult = {
  status: EnvelopeStatus
  siteAreaM2: number
  buildableAreaM2: number
  excludedAreaM2: number
  buildablePercentage: number
  buildablePolygon: Feature<Polygon | MultiPolygon> | null
  uniformSetbackM: number
  roadSetbackM: number
  warnings: string[]
}

// --------------------------------------------------
// 2. VALIDATION
// --------------------------------------------------

function isValidSetback(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

// --------------------------------------------------
// 3. BUILDABLE ENVELOPE CALCULATION
// --------------------------------------------------

export function calculateBuildableEnvelope(
  input: EnvelopeInput,
): EnvelopeResult {
  const {
    plot,
    coordinates,
    roadFacingEdge,
    uniformSetbackM,
    roadSetbackM,
  } = input

  const siteAreaM2 = turf.area(plot)
  const warnings: string[] = []

  const invalidResult = (): EnvelopeResult => ({
    status: 'invalid_input',
    siteAreaM2: 0,
    buildableAreaM2: 0,
    excludedAreaM2: 0,
    buildablePercentage: 0,
    buildablePolygon: null,
    uniformSetbackM,
    roadSetbackM,
    warnings,
  })

  if (
    !Number.isFinite(siteAreaM2) ||
    siteAreaM2 <= 0 ||
    !isValidSetback(uniformSetbackM) ||
    !isValidSetback(roadSetbackM)
  ) {
    warnings.push('Invalid plot geometry or setback values.')
    return invalidResult()
  }

  if (coordinates.length < 3) {
    warnings.push('At least three plot boundary points are required.')
    return invalidResult()
  }

  // --------------------------------------------------
  // 4. APPLY UNIFORM SETBACK
  // --------------------------------------------------

  let buildablePolygon: Feature<Polygon | MultiPolygon> | null

  if (uniformSetbackM === 0) {
    buildablePolygon = turf.feature(
      plot.geometry,
      plot.properties,
    ) as Feature<Polygon | MultiPolygon>
  } else {
    const inset = turf.buffer(
      plot,
      -uniformSetbackM,
      { units: 'meters' },
    )

    buildablePolygon = inset ?? null 

    if (!buildablePolygon) {
      warnings.push(
        'The uniform setback leaves no remaining buildable area.',
      )

      return {
        status: 'no_buildable_area',
        siteAreaM2,
        buildableAreaM2: 0,
        excludedAreaM2: siteAreaM2,
        buildablePercentage: 0,
        buildablePolygon: null,
        uniformSetbackM,
        roadSetbackM,
        warnings,
      }
    }
  }


  // --------------------------------------------------
  // 5. APPLY ADDITIONAL ROAD-FRONTAGE SETBACK
  // --------------------------------------------------

  if (roadFacingEdge !== null) {
    if (
      !Number.isInteger(roadFacingEdge) ||
      roadFacingEdge < 0 ||
      roadFacingEdge >= coordinates.length
    ) {
      warnings.push('The selected road-facing edge is invalid.')
      return invalidResult()
    }

    if (roadSetbackM > uniformSetbackM) {
      const nextIndex =
        (roadFacingEdge + 1) % coordinates.length

      const roadEdge = turf.lineString([
        coordinates[roadFacingEdge],
        coordinates[nextIndex],
      ])

      // Buffer the original road edge by the FULL
      // road setback, not just the additional difference.
      const exclusionArea = turf.buffer(
        roadEdge,
        roadSetbackM,
        { units: 'meters' },
      )

      if (exclusionArea) {
        const remaining = turf.difference(
          turf.featureCollection([
            buildablePolygon,
            exclusionArea,
          ]),
        )

        buildablePolygon = remaining ?? null

        if (!buildablePolygon) {
          warnings.push(
            'The road-facing setback leaves no remaining buildable area.',
          )

          return {
            status: 'no_buildable_area',
            siteAreaM2,
            buildableAreaM2: 0,
            excludedAreaM2: siteAreaM2,
            buildablePercentage: 0,
            buildablePolygon: null,
            uniformSetbackM,
            roadSetbackM,
            warnings,
          }
        }
      }
    }
  } else if (roadSetbackM > uniformSetbackM) {
    warnings.push(
      'No road-facing edge is selected. The additional road setback has not been applied.',
    )
  }


  // --------------------------------------------------
  // 6. CALCULATE BUILDABLE AREA
  // --------------------------------------------------

  const buildableAreaM2 = turf.area(buildablePolygon)

  if (
    !Number.isFinite(buildableAreaM2) ||
    buildableAreaM2 <= 0
  ) {
    warnings.push('No valid buildable area remains.')
    return {
      status: 'no_buildable_area',
      siteAreaM2,
      buildableAreaM2: 0,
      excludedAreaM2: siteAreaM2,
      buildablePercentage: 0,
      buildablePolygon: null,
      uniformSetbackM,
      roadSetbackM,
      warnings,
    }
  }

  const buildablePercentage =
    (buildableAreaM2 / siteAreaM2) * 100

  const excludedAreaM2 = Math.max(
    0,
    siteAreaM2 - buildableAreaM2,
  )

  // --------------------------------------------------
  // 7. DATA-QUALITY WARNINGS
  // --------------------------------------------------

  warnings.push(
    'Setback distances are configurable assumptions, not verified Bangkok legal requirements.',
  )

  warnings.push(
    'The road-edge buffer is a geometric approximation. Verify corner conditions and applicable regulations before treating the result as a legal building envelope.',
  )

  return {
    status: 'calculated',
    siteAreaM2,
    buildableAreaM2,
    excludedAreaM2,
    buildablePercentage,
    buildablePolygon,
    uniformSetbackM,
    roadSetbackM,
    warnings,
  }
}

