
import * as turf from '@turf/turf'
import type { Feature, Polygon, MultiPolygon } from 'geojson'

export type Concept = {
  id: string
  name: string
  description: string
  footprint: Feature<Polygon | MultiPolygon>
  footprintAreaM2: number
  floors: number
  grossFloorAreaM2: number
  siteCoveragePercent: number
  coverageRatio: number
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

const TEMPLATES: ConceptTemplate[] = [
  {
    id: 'courtyard-block',
    name: 'Courtyard Block',
    description:
      'A compact residential arrangement with a broader footprint and moderate building height.',
    coverageRatio: 0.58,
    floors: 8,
  },
  {
    id: 'slim-tower',
    name: 'Slim Tower',
    description:
      'A smaller footprint with more vertical massing and additional open space around the building.',
    coverageRatio: 0.34,
    floors: 14,
  },
]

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
    buildableAreaM2 <= 0 ||
    siteAreaM2 <= 0
  ) {
    return []
  }

  return TEMPLATES.map((template) => {
    // Scale the buildable geometry to create a conceptual
    // footprint. This is a massing approximation, not a
    // construction-ready building footprint.
    const scaleFactor = Math.sqrt(template.coverageRatio)

    const footprint = turf.transformScale(
      buildablePolygon,
      scaleFactor,
      { origin: 'centroid' },
    ) as Feature<Polygon | MultiPolygon>

    const footprintAreaM2 = turf.area(footprint)

    const grossFloorAreaM2 =
      footprintAreaM2 * template.floors

    const siteCoveragePercent =
      (footprintAreaM2 / siteAreaM2) * 100

    const checks: Concept['validation']['checks'] = []

    checks.push({
      name: 'Buildable footprint',
      status:
        footprintAreaM2 <= buildableAreaM2
          ? 'pass'
          : 'fail',
      detail:
        `${footprintAreaM2.toFixed(0)} m² footprint against ` +
        `${buildableAreaM2.toFixed(0)} m² available envelope.`,
    })

    if (indicativeMaxGfaM2 !== null) {
      checks.push({
        name: 'Indicative GFA',
        status:
          grossFloorAreaM2 <= indicativeMaxGfaM2
            ? 'pass'
            : 'fail',
        detail:
          `${grossFloorAreaM2.toFixed(0)} m² proposed against ` +
          `${indicativeMaxGfaM2.toFixed(0)} m² indicative GFA.`,
      })
    } else {
      checks.push({
        name: 'Indicative GFA',
        status: 'warning',
        detail:
          'No complete, verified GFA limit is available for this site.',
      })
    }

    checks.push({
      name: 'Height compliance',
      status: 'warning',
      detail:
        'Height limits have not yet been verified. Conceptual floor count is not legal approval.',
    })

    checks.push({
      name: 'Planning compliance',
      status: 'warning',
      detail:
        'Setbacks and zoning are based on scenario assumptions and draft GIS data.',
    })

    const status = checks.some(
      (check) => check.status === 'fail',
    )
      ? 'fail'
      : checks.some(
          (check) => check.status === 'warning',
        )
        ? 'warning'
        : 'pass'

    return {
      id: template.id,
      name: template.name,
      description: template.description,
      footprint,
      footprintAreaM2,
      floors: template.floors,
      grossFloorAreaM2,
      siteCoveragePercent,
      coverageRatio: template.coverageRatio,
      validation: {
        status,
        checks,
      },
    }
  })
}
