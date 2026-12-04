
import type { ZoningRecord, RuleSource } from './rules'

// --------------------------------------------------
// 1. GIS INPUT TYPE
// --------------------------------------------------

export interface GisZoningResult {
  code: string
  description: string
  area: number
  share: number
  far: number | null
  osr: number | null
  requirementsLink: string | null
  areaCode: string
}

// --------------------------------------------------
// 2. BMA DRAFT PLAN SOURCE
// --------------------------------------------------

const BMA_DRAFT_SOURCE: RuleSource = {
  authority: 'Bangkok Metropolitan Administration',
  title: 'Bangkok Comprehensive Plan — Fourth Revision',
  instrument: null,
  provision: null,
  sourceUrl:
    'https://cpudgiapp.bangkok.go.th/arcgis/rest/services/Plan4BKK/Comprehensiveplan4_15day/MapServer/1',
  publishedOn: null,
  effectiveFrom: null,
  effectiveTo: null,
  checkedOn: '2026-12-04',
}

// --------------------------------------------------
// 3. CONVERT GIS RESULTS INTO ZONING RECORDS
// --------------------------------------------------

export function toZoningRecords(
  gisResults: GisZoningResult[],
): ZoningRecord[] {
  return gisResults.map((zone) => ({
    zoneCode: zone.code,
    description: zone.description,
    areaCode: zone.areaCode,
    areaM2: zone.area,
    sharePercent: zone.share,
    far: zone.far,
    osrPercent: zone.osr,
    planName: 'Bangkok Comprehensive Plan — Fourth Revision (Draft)',
    planLegalStatus: 'draft',
    source: {
      ...BMA_DRAFT_SOURCE,
      sourceUrl: zone.requirementsLink?.trim()
        ? zone.requirementsLink
        : BMA_DRAFT_SOURCE.sourceUrl,
    },
  }))
}
