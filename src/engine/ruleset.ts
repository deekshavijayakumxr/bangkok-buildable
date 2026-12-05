export type BuildingType =
  | 'condominium'
  | 'commercial'
  | 'mixed_use'
  | 'hotel'
  | 'industrial'

export const BUILDING_TYPES: { id: BuildingType; label: string }[] = [
  { id: 'condominium', label: 'Condominium / Residential' },
  { id: 'commercial', label: 'Commercial / Office' },
  { id: 'mixed_use', label: 'Retail / Mixed-use' },
  { id: 'hotel', label: 'Hotel / Hospitality' },
  { id: 'industrial', label: 'Industrial' },
]

export function isBuildingType(v: unknown): v is BuildingType {
  return BUILDING_TYPES.some((t) => t.id === v)
}

/** Where a number comes from. Shown as a badge next to every rule and check. */
export type Basis = 'verified' | 'draft-plan' | 'assumed' | 'not-verified' | 'user' | 'computed'

export const BASIS_LABEL: Record<Basis, string> = {
  verified: 'Verified',
  'draft-plan': 'Draft plan',
  'not-verified': 'Not verified',
  assumed: 'Assumed',
  user: 'Your input',
  computed: 'Computed',
}

// VERIFIED: Ministerial Regulation No. 33 (B.E. 2535), as amended by No. 42 and No. 50.
//  Cl. 1: "high-rise" = 23.00 m or more; "extra-large" = 10,000 m2 or more
//         (all floors combined, or any single floor, in one building).
//  Cl. 4: the outermost boundary of a high-rise or extra-large building (above or below
//         ground, excluding foundations) must be 6.00 m or more from other people's land
//         or a public road.
export const HIGH_RISE_M = 23
export const HIGH_RISE_SEPARATION_M = 6
export const EXTRA_LARGE_M2 = 10000

// NOT VERIFIED: no applicable height limit is confirmed for this plot. The slope below is
// a working assumption only: max height <= 2 x distance to the opposite road edge.
export const HEIGHT_SLOPE = 2

// NOT VERIFIED: share of the plot that must stay uncovered for a high-rise building.
// Taken from a thesis summary of the building-control rules, not from the primary text.
export const OPEN_SPACE_HIGH_RISE_RESIDENTIAL = 0.3
export const OPEN_SPACE_HIGH_RISE_OTHER = 0.1

export function minOpenFraction(type: BuildingType): number {
  return type === 'condominium' || type === 'mixed_use'
    ? OPEN_SPACE_HIGH_RISE_RESIDENTIAL
    : OPEN_SPACE_HIGH_RISE_OTHER
}

// Used only if the draft-plan lookup returns no FAR or OSR for the plot.
export const FALLBACK_FAR = 6
export const FALLBACK_OSR = 7

export type LandUseVerdict = 'permitted' | 'conditional' | 'not_permitted' | 'unknown'

// Keyed by the first Thai letter of the zone code: ย residential, พ commercial, อ industrial.
// ASSUMED from the colour category. The zone's requirements document lists real permitted uses.
const LAND_USE: Record<string, Record<BuildingType, LandUseVerdict>> = {
  ย: {
    condominium: 'permitted',
    commercial: 'conditional',
    mixed_use: 'conditional',
    hotel: 'conditional',
    industrial: 'not_permitted',
  },
  พ: {
    condominium: 'permitted',
    commercial: 'permitted',
    mixed_use: 'permitted',
    hotel: 'permitted',
    industrial: 'not_permitted',
  },
  อ: {
    condominium: 'not_permitted',
    commercial: 'conditional',
    mixed_use: 'conditional',
    hotel: 'conditional',
    industrial: 'permitted',
  },
}

export function landUseFor(zoneCode: string, type: BuildingType): LandUseVerdict {
  const row = LAND_USE[zoneCode.trim().charAt(0)]
  return row ? row[type] : 'unknown'
}