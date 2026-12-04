
import type {
  PlanLegalStatus,
  ZoningRecord,
} from './rules'

// --------------------------------------------------
// 1. INPUT TYPES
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

  // Independent readiness for whole-site calculations.
  hasCompleteGfaData: boolean
  hasCompleteOsrData: boolean

  // Whole-site estimates.
  theoreticalGfaM2: number | null
  indicativeOpenSpaceM2: number | null

  // Partial estimates from zones with usable data.
  partialTheoreticalGfaM2: number | null
  partialIndicativeOpenSpaceM2: number | null

  // Site area with usable data for each calculation.
  knownFarAreaM2: number
  knownFarCoveragePercent: number
  knownOsrAreaM2: number
  knownOsrCoveragePercent: number

  // Area for which the corresponding calculation is unavailable.
  unquantifiedFarAreaM2: number
  unquantifiedOsrAreaM2: number

  hasDraftData: boolean
  hasUnknownLegalStatus: boolean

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

      zones: [],
      warnings: [
        'The site area must be a valid positive number.',
      ],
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

      zones: [],
      warnings: [
        'No zoning records are available for this site.',
      ],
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
      `${invalidGeometryZones.length} zoning record(s) contain invalid area or coverage values. These records are excluded from capacity calculations.`,
    )
  }

  if (invalidFarZones.length > 0) {
    warnings.push(
      `${invalidFarZones.length} zoning record(s) contain invalid FAR values. These records are excluded from GFA calculations.`,
    )
  }

  if (invalidOsrZones.length > 0) {
    warnings.push(
      `${invalidOsrZones.length} zoning record(s) contain invalid OSR values. These records are excluded from OSR calculations.`,
    )
  }

  // Only structurally valid records contribute to coverage.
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
      `Zoning coverage is ${zoningCoveragePercent}%. Complete, valid zoning coverage is required for whole-site capacity calculations.`,
    )
  }

  // --------------------------------------------------
  // 4A. LEGAL STATUS AND MISSING DATA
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
      'Some zoning records come from a draft plan. Calculations are scenario estimates, not confirmed legal entitlements.',
    )
  }

  if (hasUnknownLegalStatus) {
    warnings.push(
      'The legal status of one or more zoning records is unknown.',
    )
  }

  if (hasMissingFar) {
    warnings.push(
      'One or more zoning records have no FAR value. Their theoretical GFA cannot be calculated.',
    )
  }

  if (hasMissingOsr) {
    warnings.push(
      'One or more zoning records have no OSR value. Their OSR-derived open-space estimate cannot be calculated.',
    )
  }

  // --------------------------------------------------
  // 5. ZONE-BY-ZONE CALCULATIONS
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
  // 6. PARTIAL CAPACITY CALCULATIONS
  // --------------------------------------------------

  // Invalid geometry records must never contribute to
  // partial calculations, even if they contain a FAR value.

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
  // 7. INDEPENDENT WHOLE-SITE READINESS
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

  // GFA requires complete coverage and valid FAR values.
  // It does NOT require OSR data.

  const hasCompleteGfaData =
    isCoverageComplete &&
    allFarValuesAvailable

  // OSR-derived open space requires complete coverage,
  // valid FAR values AND valid OSR values.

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
  // 8. CALCULATION EXPLANATIONS
  // --------------------------------------------------

  if (partialTheoreticalGfaM2 !== null) {
    calculationNotes.push(
      `Partial theoretical GFA: ${partialTheoreticalGfaM2} m², calculated only from zones with valid area and FAR data. These zones account for ${knownFarCoveragePercent}% of the site.`,
    )
  }

  if (partialIndicativeOpenSpaceM2 !== null) {
    calculationNotes.push(
      `Partial indicative OSR-derived open space: ${partialIndicativeOpenSpaceM2} m², calculated only from zones with valid area, FAR and OSR data. These zones account for ${knownOsrCoveragePercent}% of the site.`,
    )
  }

  if (unquantifiedFarAreaM2 > 0) {
    calculationNotes.push(
      `${unquantifiedFarAreaM2} m² of the site is not quantified for GFA because its FAR data is missing, invalid or not covered by valid zoning records.`,
    )
  }

  if (unquantifiedOsrAreaM2 > 0) {
    calculationNotes.push(
      `${unquantifiedOsrAreaM2} m² of the site is not quantified for the OSR-derived estimate because its FAR/OSR data is missing, invalid or not covered by valid zoning records.`,
    )
  }

  if (hasCompleteGfaData && theoreticalGfaM2 !== null) {
    calculationNotes.push(
      'Whole-site theoretical GFA = sum of each intersecting zone area multiplied by its FAR.',
    )
  }

  if (hasCompleteOsrData && indicativeOpenSpaceM2 !== null) {
    calculationNotes.push(
      'Whole-site indicative OSR-derived open space = sum of each intersecting zone area multiplied by FAR and OSR percentage.',
    )
  }

  calculationNotes.push(
    'The OSR-derived open-space calculation is indicative only. The applicable legal OSR definition and measurement method must be verified before using it for compliance.',
  )

  calculationNotes.push(
    'These calculations do not account for setbacks, height restrictions, road-width conditions, bonuses, parking or other building-control requirements.',
  )

  calculationNotes.push(
    'Draft-plan calculations must not be interpreted as currently enforceable development rights.',
  )

  // --------------------------------------------------
  // 9. OVERALL DATA QUALITY STATUS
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
  // 10. FINAL RESULT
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

    zones,
    warnings,
    calculationNotes,
  }
}
