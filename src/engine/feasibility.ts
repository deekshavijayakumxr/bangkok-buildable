
import type {
  PlanLegalStatus,
  RuleSource,
  ZoningRecord,
} from './rules'

// --------------------------------------------------
// 1. INPUT AND OUTPUT TYPES
// --------------------------------------------------

export interface FeasibilityInput {
  siteAreaM2: number
  zoning: ZoningRecord[]
}

export interface ZoneFeasibility {
  zoneCode: string
  description: string
  areaM2: number
  sharePercent: number
  far: number | null
  osrPercent: number | null
  theoreticalGfaM2: number | null
  indicativeOpenSpaceM2: number | null
  planLegalStatus: PlanLegalStatus
}

export type FeasibilityDataStatus =
  | 'complete'
  | 'incomplete'
  | 'invalid'

export interface FeasibilityResult {
  siteAreaM2: number
  zoningCoveragePercent: number
  isCoverageComplete: boolean
  dataStatus: FeasibilityDataStatus

  // Data completeness is not legal verification.
  hasCompleteGfaData: boolean
  hasCompleteOsrData: boolean

  // Indicative capacity from available zoning data.
  theoreticalGfaM2: number | null
  indicativeOpenSpaceM2: number | null

  partialTheoreticalGfaM2: number | null
  partialIndicativeOpenSpaceM2: number | null

  knownFarAreaM2: number
  knownFarCoveragePercent: number
  knownOsrAreaM2: number
  knownOsrCoveragePercent: number

  unquantifiedFarAreaM2: number
  unquantifiedOsrAreaM2: number

  hasDraftData: boolean
  hasUnknownLegalStatus: boolean

  // Separate legal-capacity assessment.
  hasVerifiedLegalGfaData: boolean
  hasVerifiedLegalOsrData: boolean
  legalTheoreticalGfaM2: number | null
  legalIndicativeOpenSpaceM2: number | null

  zones: ZoneFeasibility[]
  warnings: string[]
  calculationNotes: string[]
}

// --------------------------------------------------
// 2. VALIDATION HELPERS
// --------------------------------------------------

function isValidPositiveNumber(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function isValidNonNegativeNumber(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

function roundToTwoDecimals(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function calculateCoverage(
  areaM2: number,
  siteAreaM2: number,
): number {
  return siteAreaM2 > 0
    ? roundToTwoDecimals((areaM2 / siteAreaM2) * 100)
    : 0
}

function isValidZoneGeometry(zone: ZoningRecord): boolean {
  return (
    isValidPositiveNumber(zone.areaM2) &&
    isValidNonNegativeNumber(zone.sharePercent) &&
    zone.sharePercent <= 100
  )
}

function isValidFar(zone: ZoningRecord): boolean {
  return (
    zone.far !== null &&
    isValidNonNegativeNumber(zone.far)
  )
}

function isValidOsr(zone: ZoningRecord): boolean {
  return (
    zone.osrPercent !== null &&
    isValidNonNegativeNumber(zone.osrPercent)
  )
}

// A legal-capacity calculation requires an explicitly effective
// plan and a traceable source with validity information.
// Draft and unknown records can never qualify.
function hasVerifiedEffectiveSource(
  status: PlanLegalStatus,
  source: RuleSource | null,
): boolean {
  if (
    status !== 'effective' ||
    source === null ||
    !source.authority.trim() ||
    !source.title.trim() ||
    !source.sourceUrl?.trim() ||
    !source.effectiveFrom ||
    !source.checkedOn
  ) {
    return false
  }

  const effectiveFrom = Date.parse(source.effectiveFrom)
  const checkedOn = Date.parse(source.checkedOn)

  if (
    !Number.isFinite(effectiveFrom) ||
    !Number.isFinite(checkedOn)
  ) {
    return false
  }

  if (source.effectiveTo !== null) {
    const effectiveTo = Date.parse(source.effectiveTo)

    if (
      !Number.isFinite(effectiveTo) ||
      effectiveTo < Date.now()
    ) {
      return false
    }
  }

  return effectiveFrom <= Date.now()
}

// --------------------------------------------------
// 3. MAIN FEASIBILITY CALCULATION
// --------------------------------------------------

export function calculateFeasibility(
  input: FeasibilityInput,
): FeasibilityResult {
  const warnings: string[] = []
  const calculationNotes: string[] = []

  const { siteAreaM2, zoning } = input

  // --------------------------------------------------
  // 3A. INVALID SITE AREA
  // --------------------------------------------------

  if (!isValidPositiveNumber(siteAreaM2)) {
    return {
      siteAreaM2,
      zoningCoveragePercent: 0,
      isCoverageComplete: false,
      dataStatus: 'invalid',

      hasCompleteGfaData: false,
      hasCompleteOsrData: false,

      theoreticalGfaM2: null,
      indicativeOpenSpaceM2: null,
      partialTheoreticalGfaM2: null,
      partialIndicativeOpenSpaceM2: null,

      knownFarAreaM2: 0,
      knownFarCoveragePercent: 0,
      knownOsrAreaM2: 0,
      knownOsrCoveragePercent: 0,

      unquantifiedFarAreaM2: 0,
      unquantifiedOsrAreaM2: 0,

      hasDraftData: false,
      hasUnknownLegalStatus: false,

      hasVerifiedLegalGfaData: false,
      hasVerifiedLegalOsrData: false,
      legalTheoreticalGfaM2: null,
      legalIndicativeOpenSpaceM2: null,

      zones: [],
      warnings: ['The site area must be a valid positive number.'],
      calculationNotes: [],
    }
  }

  // --------------------------------------------------
  // 3B. MISSING ZONING DATA
  // --------------------------------------------------

  if (!Array.isArray(zoning) || zoning.length === 0) {
    return {
      siteAreaM2,
      zoningCoveragePercent: 0,
      isCoverageComplete: false,
      dataStatus: 'incomplete',

      hasCompleteGfaData: false,
      hasCompleteOsrData: false,

      theoreticalGfaM2: null,
      indicativeOpenSpaceM2: null,
      partialTheoreticalGfaM2: null,
      partialIndicativeOpenSpaceM2: null,

      knownFarAreaM2: 0,
      knownFarCoveragePercent: 0,
      knownOsrAreaM2: 0,
      knownOsrCoveragePercent: 0,

      unquantifiedFarAreaM2: siteAreaM2,
      unquantifiedOsrAreaM2: siteAreaM2,

      hasDraftData: false,
      hasUnknownLegalStatus: false,

      hasVerifiedLegalGfaData: false,
      hasVerifiedLegalOsrData: false,
      legalTheoreticalGfaM2: null,
      legalIndicativeOpenSpaceM2: null,

      zones: [],
      warnings: ['No zoning records are available for this site.'],
      calculationNotes: [],
    }
  }

  // --------------------------------------------------
  // 4. VALIDATE ZONING RECORDS
  // --------------------------------------------------

  const invalidGeometryZones = zoning.filter(
    zone => !isValidZoneGeometry(zone),
  )

  const invalidFarZones = zoning.filter(
    zone =>
      zone.far !== null &&
      !isValidNonNegativeNumber(zone.far),
  )

  const invalidOsrZones = zoning.filter(
    zone =>
      zone.osrPercent !== null &&
      !isValidNonNegativeNumber(zone.osrPercent),
  )

  const hasInvalidInput =
    invalidGeometryZones.length > 0 ||
    invalidFarZones.length > 0 ||
    invalidOsrZones.length > 0

  if (invalidGeometryZones.length > 0) {
    warnings.push(
      `${invalidGeometryZones.length} zoning record(s) contain invalid area or coverage values.`,
    )
  }

  if (invalidFarZones.length > 0) {
    warnings.push(
      `${invalidFarZones.length} zoning record(s) contain invalid FAR values.`,
    )
  }

  if (invalidOsrZones.length > 0) {
    warnings.push(
      `${invalidOsrZones.length} zoning record(s) contain invalid OSR values.`,
    )
  }

  const validGeometryZones = zoning.filter(
    isValidZoneGeometry,
  )

  const zoningCoveragePercent = roundToTwoDecimals(
    validGeometryZones.reduce(
      (total, zone) => total + zone.sharePercent,
      0,
    ),
  )

  const isCoverageComplete =
    invalidGeometryZones.length === 0 &&
    zoningCoveragePercent >= 99 &&
    zoningCoveragePercent <= 101

  if (!isCoverageComplete) {
    warnings.push(
      `Zoning coverage is ${zoningCoveragePercent}%. Complete valid coverage is required for whole-site calculations.`,
    )
  }

  // --------------------------------------------------
  // 4A. LEGAL STATUS
  // --------------------------------------------------

  const hasDraftData = zoning.some(
    zone => zone.planLegalStatus === 'draft',
  )

  const hasUnknownLegalStatus = zoning.some(
    zone => zone.planLegalStatus === 'unknown',
  )

  const hasMissingFar = zoning.some(
    zone => zone.far === null,
  )

  const hasMissingOsr = zoning.some(
    zone => zone.osrPercent === null,
  )

  if (hasDraftData) {
    warnings.push(
      'Draft-plan zoning values are used only for indicative scenario estimates, not legal entitlements.',
    )
  }

  if (hasUnknownLegalStatus) {
    warnings.push(
      'One or more zoning records have unknown legal status and cannot establish legal development capacity.',
    )
  }

  if (hasMissingFar) {
    warnings.push(
      'One or more zoning records have no FAR value.',
    )
  }

  if (hasMissingOsr) {
    warnings.push(
      'One or more zoning records have no OSR value.',
    )
  }

  // --------------------------------------------------
  // 5. ZONE-BY-ZONE INDICATIVE CALCULATIONS
  // --------------------------------------------------

  const zones: ZoneFeasibility[] = zoning.map(zone => {
    const validGeometry = isValidZoneGeometry(zone)
    const validFar = isValidFar(zone)
    const validOsr = isValidOsr(zone)

    const theoreticalGfaM2 =
      validGeometry && validFar
        ? zone.areaM2 * zone.far!
        : null

    const indicativeOpenSpaceM2 =
      validGeometry && validFar && validOsr
        ? zone.areaM2 *
          zone.far! *
          (zone.osrPercent! / 100)
        : null

    return {
      zoneCode: zone.zoneCode,
      description: zone.description,

      areaM2: Number.isFinite(zone.areaM2)
        ? roundToTwoDecimals(zone.areaM2)
        : 0,

      sharePercent: Number.isFinite(zone.sharePercent)
        ? roundToTwoDecimals(zone.sharePercent)
        : 0,

      far: validFar ? zone.far : null,
      osrPercent: validOsr ? zone.osrPercent : null,

      theoreticalGfaM2:
        theoreticalGfaM2 === null
          ? null
          : roundToTwoDecimals(theoreticalGfaM2),

      indicativeOpenSpaceM2:
        indicativeOpenSpaceM2 === null
          ? null
          : roundToTwoDecimals(indicativeOpenSpaceM2),

      planLegalStatus: zone.planLegalStatus,
    }
  })

  // --------------------------------------------------
  // 6. PARTIAL INDICATIVE CAPACITY
  // --------------------------------------------------

  const zonesWithFar = zoning.filter(
    zone =>
      isValidZoneGeometry(zone) &&
      isValidFar(zone),
  )

  const zonesWithOsr = zoning.filter(
    zone =>
      isValidZoneGeometry(zone) &&
      isValidFar(zone) &&
      isValidOsr(zone),
  )

  const knownFarAreaM2 = zonesWithFar.reduce(
    (total, zone) => total + zone.areaM2,
    0,
  )

  const knownOsrAreaM2 = zonesWithOsr.reduce(
    (total, zone) => total + zone.areaM2,
    0,
  )

  if (knownFarAreaM2 > siteAreaM2 * 1.001) {
    warnings.push(
      'Known FAR area exceeds the site area. Possible overlapping zoning features detected; partial GFA may be overstated.',
    )
  }

  if (knownOsrAreaM2 > siteAreaM2 * 1.001) {
    warnings.push(
      'Known OSR area exceeds the site area. Possible overlapping zoning features detected; partial OSR may be overstated.',
    )
  }

  const partialTheoreticalGfaM2 =
    zonesWithFar.length > 0
      ? roundToTwoDecimals(
          zonesWithFar.reduce(
            (total, zone) =>
              total + zone.areaM2 * zone.far!,
            0,
          ),
        )
      : null

  const partialIndicativeOpenSpaceM2 =
  zonesWithOsr.length > 0
    ? roundToTwoDecimals(
        zonesWithOsr.reduce(
          (total, zone) =>
            total +
            zone.areaM2 *
              zone.far! *
              (zone.osrPercent! / 100),
          0,
        ),
      )
    : null

  const knownFarCoveragePercent = calculateCoverage(
    knownFarAreaM2,
    siteAreaM2,
  )

  const knownOsrCoveragePercent = calculateCoverage(
    knownOsrAreaM2,
    siteAreaM2,
  )

  const unquantifiedFarAreaM2 = roundToTwoDecimals(
    Math.max(0, siteAreaM2 - knownFarAreaM2),
  )

  const unquantifiedOsrAreaM2 = roundToTwoDecimals(
    Math.max(0, siteAreaM2 - knownOsrAreaM2),
  )

  // --------------------------------------------------
  // 7. INDICATIVE WHOLE-SITE READINESS
  // --------------------------------------------------

  const allFarValuesAvailable = zoning.every(
    zone =>
      isValidZoneGeometry(zone) &&
      isValidFar(zone),
  )

  const allOsrValuesAvailable = zoning.every(
    zone =>
      isValidZoneGeometry(zone) &&
      isValidFar(zone) &&
      isValidOsr(zone),
  )

  const hasCompleteGfaData =
    isCoverageComplete &&
    allFarValuesAvailable

  const hasCompleteOsrData =
    isCoverageComplete &&
    allOsrValuesAvailable

  const theoreticalGfaM2 =
    hasCompleteGfaData
      ? partialTheoreticalGfaM2
      : null

  const indicativeOpenSpaceM2 =
    hasCompleteOsrData
      ? partialIndicativeOpenSpaceM2
      : null

  // --------------------------------------------------
  // 8. SEPARATE LEGAL-CAPACITY READINESS
  // --------------------------------------------------

  const allZonesHaveVerifiedSources = zoning.every(
    zone =>
      hasVerifiedEffectiveSource(
        zone.planLegalStatus,
        zone.source,
      ),
  )

  const hasVerifiedLegalGfaData =
    isCoverageComplete &&
    allFarValuesAvailable &&
    allZonesHaveVerifiedSources

  const hasVerifiedLegalOsrData =
    isCoverageComplete &&
    allOsrValuesAvailable &&
    allZonesHaveVerifiedSources

  const legalTheoreticalGfaM2 =
    hasVerifiedLegalGfaData
      ? theoreticalGfaM2
      : null

  const legalIndicativeOpenSpaceM2 =
    hasVerifiedLegalOsrData
      ? indicativeOpenSpaceM2
      : null

  if (!hasVerifiedLegalGfaData) {
    calculationNotes.push(
      'Legal GFA capacity is not verified. Draft, unknown or insufficiently sourced zoning data cannot establish legal development rights.',
    )
  }

  if (!hasVerifiedLegalOsrData) {
    calculationNotes.push(
      'Legal OSR compliance is not verified. The indicative OSR-derived estimate must not be treated as a legal compliance result.',
    )
  }

  // --------------------------------------------------
  // 9. CALCULATION EXPLANATIONS
  // --------------------------------------------------

  if (partialTheoreticalGfaM2 !== null) {
    calculationNotes.push(
      `Partial indicative GFA: ${partialTheoreticalGfaM2} m², calculated from zones with valid area and FAR data covering ${knownFarCoveragePercent}% of the site.`,
    )
  }

  if (partialIndicativeOpenSpaceM2 !== null) {
    calculationNotes.push(
      `Partial indicative OSR-derived open space: ${partialIndicativeOpenSpaceM2} m², calculated from zones with valid area, FAR and OSR data covering ${knownOsrCoveragePercent}% of the site.`,
    )
  }

  if (unquantifiedFarAreaM2 > 0) {
    calculationNotes.push(
      `${unquantifiedFarAreaM2} m² of the site is not quantified for GFA because FAR data is missing, invalid or uncovered.`,
    )
  }

  if (unquantifiedOsrAreaM2 > 0) {
    calculationNotes.push(
      `${unquantifiedOsrAreaM2} m² of the site is not quantified for the OSR-derived estimate because FAR or OSR data is missing, invalid or uncovered.`,
    )
  }

  if (hasCompleteGfaData && theoreticalGfaM2 !== null) {
    calculationNotes.push(
      'Indicative whole-site GFA = sum of each intersecting zone area multiplied by its available FAR.',
    )
  }

  if (hasCompleteOsrData && indicativeOpenSpaceM2 !== null) {
    calculationNotes.push(
      'Indicative whole-site OSR-derived open space = sum of each intersecting zone area multiplied by FAR and OSR percentage.',
    )
  }

  calculationNotes.push(
    'The OSR-derived open-space calculation is indicative only. The applicable legal OSR definition and measurement method must be verified before using it for compliance.',
  )

  calculationNotes.push(
    'These capacity calculations do not account for setbacks, height restrictions, road-width conditions, bonuses, parking or other building-control requirements.',
  )

  calculationNotes.push(
    'A complete dataset does not automatically mean that its planning rules are legally effective or applicable.',
  )

  // --------------------------------------------------
  // 10. OVERALL DATA QUALITY STATUS
  // --------------------------------------------------

  const hasCompleteCapacity =
    hasCompleteGfaData &&
    hasCompleteOsrData

  const dataStatus: FeasibilityDataStatus =
    hasInvalidInput
      ? 'invalid'
      : hasCompleteCapacity
        ? 'complete'
        : 'incomplete'

  // --------------------------------------------------
  // 11. FINAL RESULT
  // --------------------------------------------------

  return {
    siteAreaM2,
    zoningCoveragePercent,
    isCoverageComplete,
    dataStatus,

    hasCompleteGfaData,
    hasCompleteOsrData,

    theoreticalGfaM2,
    indicativeOpenSpaceM2,

    partialTheoreticalGfaM2,
    partialIndicativeOpenSpaceM2,

    knownFarAreaM2: roundToTwoDecimals(knownFarAreaM2),
    knownFarCoveragePercent,

    knownOsrAreaM2: roundToTwoDecimals(knownOsrAreaM2),
    knownOsrCoveragePercent,

    unquantifiedFarAreaM2,
    unquantifiedOsrAreaM2,

    hasDraftData,
    hasUnknownLegalStatus,

    hasVerifiedLegalGfaData,
    hasVerifiedLegalOsrData,
    legalTheoreticalGfaM2,
    legalIndicativeOpenSpaceM2,

    zones,
    warnings,
    calculationNotes,
  }
}
