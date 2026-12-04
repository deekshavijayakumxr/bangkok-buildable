
export type RuleStatus =
  | 'verified'
  | 'draft'
  | 'assumed'
  | 'not_verified'
  | 'superseded'

export type RuleCategory =
  | 'land_use'
  | 'far'
  | 'osr'
  | 'setback'
  | 'road'
  | 'height'
  | 'open_space'
  | 'parking'
  | 'building_control'
  | 'other'

export type PlanLegalStatus =
  | 'effective'
  | 'draft'
  | 'unknown'

export type DevelopmentType =
  | 'condominium'
  | 'commercial'
  | 'retail'
  | 'mixed_use'
  | 'hotel'
  | 'industrial'

export type ComplianceStatus =
  | 'pass'
  | 'fail'
  | 'not_verified'
  | 'not_applicable'

export interface RuleSource {
  authority: string
  title: string
  instrument: string | null
  provision: string | null
  sourceUrl: string | null
  publishedOn: string | null
  effectiveFrom: string | null
  effectiveTo: string | null
  checkedOn: string | null
}

export interface PlanningRule {
  id: string
  name: string
  category: RuleCategory
  value: number | null
  unit: string
  status: RuleStatus
  jurisdiction: string
  source: RuleSource | null
  appliesWhen: string[]
  exceptions: string[]
  notes: string
}

export interface ZoningRecord {
  zoneCode: string
  description: string
  areaCode: string
  areaM2: number
  sharePercent: number
  far: number | null
  osrPercent: number | null
  planName: string
  planLegalStatus: PlanLegalStatus
  source: RuleSource | null
}

export interface DevelopmentPermission {
  developmentType: DevelopmentType
  status: ComplianceStatus
  explanation: string
  source: RuleSource | null
}

export interface SitePlanningContext {
  jurisdiction: string
  zoning: ZoningRecord[]
  buildingRules: PlanningRule[]
  developmentPermissions: DevelopmentPermission[]
}

export interface ComplianceResult {
  ruleId: string
  status: ComplianceStatus
  actualValue: number | null
  permittedValue: number | null
  unit: string
  explanation: string
}

export function getRuleStatusLabel(status: RuleStatus): string {
  const labels: Record<RuleStatus, string> = {
    verified: 'Verified',
    draft: 'Draft',
    assumed: 'Assumed',
    not_verified: 'Not verified',
    superseded: 'Superseded',
  }

  return labels[status]
}

export function getPlanStatusLabel(
  status: PlanLegalStatus,
): string {
  const labels: Record<PlanLegalStatus, string> = {
    effective: 'Currently effective plan',
    draft: 'Draft plan',
    unknown: 'Legal status unknown',
  }

  return labels[status]
}

export function canUseRuleForLegalCompliance(
  rule: PlanningRule,
): boolean {
  return (
    rule.status === 'verified' &&
    rule.source !== null &&
    rule.source.authority.trim().length > 0 &&
    rule.source.sourceUrl !== null &&
    rule.source.sourceUrl.trim().length > 0
  )
}

export function evaluateMaximum(
  rule: PlanningRule,
  actualValue: number | null,
): ComplianceResult {
  if (
    actualValue === null ||
    rule.value === null ||
    !Number.isFinite(actualValue) ||
    !Number.isFinite(rule.value) ||
    !canUseRuleForLegalCompliance(rule)
  ) {
    return {
      ruleId: rule.id,
      status: 'not_verified',
      actualValue,
      permittedValue: rule.value,
      unit: rule.unit,
      explanation:
        'A verified applicable rule and valid measurement are required before this check can pass or fail.',
    }
  }

  const passed = actualValue <= rule.value

  return {
    ruleId: rule.id,
    status: passed ? 'pass' : 'fail',
    actualValue,
    permittedValue: rule.value,
    unit: rule.unit,
    explanation: passed
      ? `The measured value is within the verified maximum of ${rule.value} ${rule.unit}.`
      : `The measured value exceeds the verified maximum of ${rule.value} ${rule.unit}.`,
  }
}

export function evaluateMinimum(
  rule: PlanningRule,
  actualValue: number | null,
): ComplianceResult {
  if (
    actualValue === null ||
    rule.value === null ||
    !Number.isFinite(actualValue) ||
    !Number.isFinite(rule.value) ||
    !canUseRuleForLegalCompliance(rule)
  ) {
    return {
      ruleId: rule.id,
      status: 'not_verified',
      actualValue,
      permittedValue: rule.value,
      unit: rule.unit,
      explanation:
        'A verified applicable rule and valid measurement are required before this check can pass or fail.',
    }
  }

  const passed = actualValue >= rule.value

  return {
    ruleId: rule.id,
    status: passed ? 'pass' : 'fail',
    actualValue,
    permittedValue: rule.value,
    unit: rule.unit,
    explanation: passed
      ? `The measured value meets the verified minimum of ${rule.value} ${rule.unit}.`
      : `The measured value is below the verified minimum of ${rule.value} ${rule.unit}.`,
  }
}

export function getZoningSummary(
  zoning: ZoningRecord[],
) {
  const totalCoverage = zoning.reduce(
    (sum, zone) => sum + zone.sharePercent,
    0,
  )

  const hasCompleteCoverage =
    zoning.length > 0 &&
    totalCoverage >= 99 &&
    totalCoverage <= 101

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

  return {
    totalCoverage,
    hasCompleteCoverage,
    hasDraftData,
    hasUnknownLegalStatus,
    hasMissingFar,
    hasMissingOsr,
  }
}

export function getDevelopmentPermission(
  permissions: DevelopmentPermission[],
  developmentType: DevelopmentType,
): DevelopmentPermission {
  return (
    permissions.find(
      permission =>
        permission.developmentType === developmentType,
    ) ?? {
      developmentType,
      status: 'not_verified',
      explanation:
        'No verified land-use permission assessment is available for this development type.',
      source: null,
    }
  )
}
