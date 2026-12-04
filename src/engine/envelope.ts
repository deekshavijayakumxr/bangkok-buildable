
import * as turf from '@turf/turf'
import type { Feature, Polygon, MultiPolygon } from 'geojson'

export type EnvelopeInput = {
  plot: Feature<Polygon>
  coordinates: [number, number][]
  roadFacingEdge: number | null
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

function isValidSetback(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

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

  const result = (
    status: EnvelopeStatus,
    polygon: Feature<Polygon | MultiPolygon> | null,
  ): EnvelopeResult => {
    const area = polygon ? turf.area(polygon) : 0

    return {
      status,
      siteAreaM2,
      buildableAreaM2: area,
      excludedAreaM2: Math.max(0, siteAreaM2 - area),
      buildablePercentage:
        siteAreaM2 > 0 ? (area / siteAreaM2) * 100 : 0,
      buildablePolygon: polygon,
      uniformSetbackM,
      roadSetbackM,
      warnings,
    }
  }

  if (
    !Number.isFinite(siteAreaM2) ||
    siteAreaM2 <= 0 ||
    !isValidSetback(uniformSetbackM) ||
    !isValidSetback(roadSetbackM) ||
    coordinates.length < 3
  ) {
    warnings.push('Invalid plot geometry or setback values.')
    return result('invalid_input', null)
  }

  if (
    roadFacingEdge !== null &&
    (!Number.isInteger(roadFacingEdge) ||
      roadFacingEdge < 0 ||
      roadFacingEdge >= coordinates.length)
  ) {
    warnings.push('The selected road-facing edge is invalid.')
    return result('invalid_input', null)
  }

  // 1. Apply the general setback to the whole plot.
  let buildablePolygon: Feature<Polygon | MultiPolygon> | null

  if (uniformSetbackM === 0) {
    buildablePolygon = turf.feature(
      plot.geometry,
      plot.properties,
    ) as Feature<Polygon | MultiPolygon>
  } else {
    buildablePolygon = turf.buffer(plot, -uniformSetbackM, {
      units: 'meters',
    }) as Feature<Polygon | MultiPolygon> | null
  }

  if (!buildablePolygon) {
    warnings.push('The general setback leaves no remaining buildable area.')
    return result('no_buildable_area', null)
  }

  // 2. Determine the road-facing edge.
  // If none is selected, use the longest edge provisionally.
  let selectedEdge = roadFacingEdge

  if (selectedEdge === null) {
    let longestLength = -1
    selectedEdge = 0

    for (let i = 0; i < coordinates.length; i++) {
      const next = (i + 1) % coordinates.length
      const edge = turf.lineString([
        coordinates[i],
        coordinates[next],
      ])
      const edgeLength = turf.length(edge, { units: 'meters' })

      if (edgeLength > longestLength) {
        longestLength = edgeLength
        selectedEdge = i
      }
    }

    warnings.push(
      'No road-facing edge was selected. The longest plot edge is being used provisionally.',
    )
  }

  // 3. Apply the FULL road setback from the original plot edge.
  if (roadSetbackM > 0 && selectedEdge !== null) {
    const next = (selectedEdge + 1) % coordinates.length

    const roadEdge = turf.lineString([
      coordinates[selectedEdge],
      coordinates[next],
    ])

    const roadExclusion = turf.buffer(
      roadEdge,
      roadSetbackM,
      { units: 'meters' },
    )

    if (roadExclusion) {
      buildablePolygon = turf.difference(
        turf.featureCollection([
          buildablePolygon,
          roadExclusion,
        ]),
      ) as Feature<Polygon | MultiPolygon> | null
    }
  }

  if (!buildablePolygon) {
    warnings.push('The applied setbacks leave no remaining buildable area.')
    return result('no_buildable_area', null)
  }

  // 4. Validate and calculate the final area.
  const finalArea = turf.area(buildablePolygon)

  if (!Number.isFinite(finalArea) || finalArea <= 0) {
    warnings.push('No valid buildable area remains.')
    return result('no_buildable_area', null)
  }

  warnings.push(
    'Setback distances are configurable assumptions, not verified Bangkok legal requirements.',
  )

  warnings.push(
    'The road-facing setback is approximated using a buffered boundary edge. Verify road frontage and corner conditions before relying on the result.',
  )

  return result('calculated', buildablePolygon)
}
