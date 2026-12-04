
import * as turf from '@turf/turf'
import type { Feature, Polygon, MultiPolygon } from 'geojson'

export type Concept = {
  id: string
  name: string
  description: string
  footprint: Feature<Polygon | MultiPolygon>
  footprintAreaM2: number
  floors: number
  floorToFloorHeightM: number
  conceptualHeightM: number
  grossFloorAreaM2: number
  siteCoveragePercent: number
  coverageRatio: number
  footprintInsideEnvelope: boolean
  validation: {
    status: 'pass' | 'warning' | 'fail'
    checks: {
      name: string
      status: 'pass' | 'warning' | 'fail'
      detail: string
    }[]
  }
}

export type ConceptInput = {
  buildablePolygon: Feature<Polygon | MultiPolygon> | null
  buildableAreaM2: number
  siteAreaM2: number
  indicativeMaxGfaM2: number | null
}

type ConceptTemplate = {
  id: string
  name: string
  description: string
  coverageRatio: number
  floors: number
}

const FLOOR_TO_FLOOR_HEIGHT_M = 3.2

const TEMPLATES: ConceptTemplate[] = [
  {
    id: 'courtyard-block',
    name: 'Courtyard Block',
    description:
      'A mid-rise residential block with a broader footprint and a central open-air courtyard.',
    coverageRatio: 0.58,
    floors: 8,
  },
  {
    id: 'slim-tower',
    name: 'Slim Tower',
    description:
      'A slender residential tower with a smaller footprint and more open space around the building.',
    coverageRatio: 0.34,
    floors: 14,
  },
]

function createContainedFootprint(
  buildablePolygon: Feature<Polygon | MultiPolygon>,
  coverageRatio: number,
): Feature<Polygon | MultiPolygon> {
  const origin = turf.centroid(buildablePolygon)

  let scaleFactor = Math.sqrt(coverageRatio)

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const footprint = turf.transformScale(
      buildablePolygon,
      scaleFactor,
      { origin: origin.geometry.coordinates },
    ) as Feature<Polygon | MultiPolygon>

    if (turf.booleanWithin(footprint, buildablePolygon)) {
      return footprint
    }

    scaleFactor *= 0.88
  }

  return turf.feature(
    buildablePolygon.geometry,
    buildablePolygon.properties,
  ) as Feature<Polygon | MultiPolygon>
}

export function generateConcepts(
  input: ConceptInput,
): Concept[] {
  const {
    buildablePolygon,
    buildableAreaM2,
    siteAreaM2,
    indicativeMaxGfaM2,
  } = input

  if (
    !buildablePolygon ||
    !Number.isFinite(buildableAreaM2) ||
    !Number.isFinite(siteAreaM2) ||
    buildableAreaM2 <= 0 ||
    siteAreaM2 <= 0
  ) {
    return []
  }

  return TEMPLATES.map((template) => {
    const footprint = createContainedFootprint(
      buildablePolygon,
      template.coverageRatio,
    )

    const footprintAreaM2 = turf.area(footprint)
    const footprintInsideEnvelope = turf.booleanWithin(
      footprint,
      buildablePolygon,
    )

    const grossFloorAreaM2 =
      footprintAreaM2 * template.floors

    const conceptualHeightM =
      template.floors * FLOOR_TO_FLOOR_HEIGHT_M

    const siteCoveragePercent =
      (footprintAreaM2 / siteAreaM2) * 100

    const checks: Concept['validation']['checks'] = [
      {
        name: 'Footprint area',
        status:
          footprintAreaM2 <= buildableAreaM2
            ? 'pass'
            : 'fail',
        detail:
          `${footprintAreaM2.toFixed(0)} m² proposed footprint against ` +
          `${buildableAreaM2.toFixed(0)} m² available buildable area.`,
      },
      {
        name: 'Footprint containment',
        status: footprintInsideEnvelope ? 'pass' : 'fail',
        detail: footprintInsideEnvelope
          ? 'The proposed footprint is contained within the calculated buildable envelope.'
          : 'The proposed footprint extends outside the calculated buildable envelope.',
      },
      {
        name: 'Draft-plan GFA reference',
        status: 'warning',
        detail:
          indicativeMaxGfaM2 === null
            ? 'A verified legal GFA limit is unavailable for this site.'
            : `${grossFloorAreaM2.toFixed(0)} m² proposed GFA compared with ${indicativeMaxGfaM2.toFixed(0)} m² draft-plan reference. This is not a verified legal limit.`,
      },
      {
        name: 'Conceptual building height',
        status: 'warning',
        detail:
          `${template.floors} conceptual floors at ` +
          `${FLOOR_TO_FLOOR_HEIGHT_M.toFixed(1)} m per floor, ` +
          `giving an estimated massing height of ${conceptualHeightM.toFixed(1)} m. ` +
          'This is a visualisation assumption, not a verified legal height limit.',
      },
      {
        name: 'Planning compliance',
        status: 'warning',
        detail:
          'Applicable legal FAR, OSR, height and building-control requirements have not been fully verified. Setbacks remain scenario assumptions.',
      },
    ]

    const status = checks.some(
      (check) => check.status === 'fail',
    )
      ? 'fail'
      : 'warning'

    return {
      id: template.id,
      name: template.name,
      description: template.description,
      footprint,
      footprintAreaM2,
      floors: template.floors,
      floorToFloorHeightM: FLOOR_TO_FLOOR_HEIGHT_M,
      conceptualHeightM,
      grossFloorAreaM2,
      siteCoveragePercent,
      coverageRatio: footprintAreaM2 / buildableAreaM2,
      footprintInsideEnvelope,
      validation: {
        status,
        checks,
      },
    }
  })
}
