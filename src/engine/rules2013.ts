import type { PlanningRule, RuleSource, ZoningRecord } from './rules'

// Brown zones (high-density residential) under the 2013 Bangkok Comprehensive Plan.
// FAR and OSR below were read from the Royal Gazette text, articles 15-17.
// Rules that came only from a thesis summary are marked 'not_verified'
// so the compliance checks refuse to pass or fail them.

export type BrownZoneCode = 'ย.8' | 'ย.9' | 'ย.10'

const GAZETTE_URL = 'https://download.asa.or.th/03media/04law/cpa/mr56-bma.pdf'
const JURISDICTION = 'Bangkok, Thailand'

const ZONE_TABLE: Record<
  BrownZoneCode,
  { far: number; osrPercent: number; article: string }
> = {
  'ย.8': { far: 6, osrPercent: 5, article: 'Article 15' },
  'ย.9': { far: 7, osrPercent: 4.5, article: 'Article 16' },
  'ย.10': { far: 8, osrPercent: 4, article: 'Article 17' },
}

function gazetteSource(provision: string): RuleSource {
  return {
    authority: 'Royal Gazette of Thailand (Ministerial Regulation)',
    title:
      'Ministerial Regulation enforcing the Bangkok Comprehensive Plan B.E. 2556 (2013)',
    instrument: 'Royal Gazette vol. 130, section 41 ก',
    provision,
    sourceUrl: GAZETTE_URL,
    publishedOn: '2013-05-16',
    effectiveFrom: null,
    effectiveTo: null,
    checkedOn: '2026-12-04',
  }
}

function zoneAppliesWhen(zone: BrownZoneCode): string[] {
  return [`Land-use zone ${zone} (brown, high-density residential)`]
}

export function getRules2013(zone: BrownZoneCode): PlanningRule[] {
  const z = ZONE_TABLE[zone]
  const key = zone.replace('.', '')

  return [
    {
      id: `bkk2013-${key}-far`,
      name: 'Floor area ratio (maximum)',
      category: 'far',
      value: z.far,
      unit: ': 1 (total floor area / site area)',
      status: 'verified',
      jurisdiction: JURISDICTION,
      source: gazetteSource(z.article),
      appliesWhen: zoneAppliesWhen(zone),
      exceptions: ['FAR bonuses of up to 20% in total (articles 51-57).'],
      notes: 'Measured over all floors of all buildings on the site.',
    },
    {
      id: `bkk2013-${key}-osr`,
      name: 'Open space ratio (minimum)',
      category: 'osr',
      value: z.osrPercent,
      unit: '% of total floor area',
      status: 'verified',
      jurisdiction: JURISDICTION,
      source: gazetteSource(z.article),
      appliesWhen: zoneAppliesWhen(zone),
      exceptions: [],
      notes:
        'Open space is measured against total floor area, not site area. It cannot fall below the building-control minimum.',
    },
    {
      id: `bkk2013-${key}-permeable`,
      name: 'Planting area within open space (minimum)',
      category: 'open_space',
      value: 50,
      unit: '% of required open space',
      status: 'verified',
      jurisdiction: JURISDICTION,
      source: gazetteSource(z.article),
      appliesWhen: zoneAppliesWhen(zone),
      exceptions: [],
      notes: 'At least half of the open space must be permeable ground for planting.',
    },
    {
      id: 'bkk-bca-highrise-open-space',
      name: 'Open space for high-rise residential (minimum)',
      category: 'open_space',
      value: 30,
      unit: '% of site area',
      status: 'not_verified',
      jurisdiction: JURISDICTION,
      source: null,
      appliesWhen: ['High-rise residential building (23 m or taller)'],
      exceptions: [],
      notes:
        'From a 2020 Chulalongkorn thesis summary of Ministerial Regulation 33. Check against the primary text.',
    },
    {
      id: 'bkk-bca-highrise-setback',
      name: 'Setback from neighbouring boundaries and public road, high-rise',
      category: 'setback',
      value: 6,
      unit: 'm',
      status: 'not_verified',
      jurisdiction: JURISDICTION,
      source: null,
      appliesWhen: ['High-rise building (23 m or taller)'],
      exceptions: [],
      notes:
        'From a 2020 Chulalongkorn thesis summary of Ministerial Regulation 33. Check against the primary text.',
    },
    {
      id: 'bkk-bca-height-road-ratio',
      name: 'Height limit from road width',
      category: 'height',
      value: 2,
      unit: 'x horizontal distance to the far side of the nearest public road',
      status: 'not_verified',
      jurisdiction: JURISDICTION,
      source: null,
      appliesWhen: ['All buildings'],
      exceptions: ['Extra rules for corner plots and plots on two roads.'],
      notes:
        'From a 2020 Chulalongkorn thesis summary of Ministerial Regulation 55. Check against the primary text.',
    },
    {
      id: 'bkk-bca-highrise-threshold',
      name: 'High-rise threshold',
      category: 'building_control',
      value: 23,
      unit: 'm building height',
      status: 'not_verified',
      jurisdiction: JURISDICTION,
      source: null,
      appliesWhen: ['All buildings'],
      exceptions: [],
      notes:
        'Reported in a Thammasat paper and a Chulalongkorn thesis. Check against the Building Control Act text.',
    },
  ]
}

// Plan status is 'unknown' until you find and cite the instrument that extended
// the 2013 plan past its original five-year period. Change it to 'effective' then.
export function getZoningRecord2013(zone: BrownZoneCode): ZoningRecord {
  const z = ZONE_TABLE[zone]
  return {
    zoneCode: zone,
    description: 'High-density residential (brown)',
    areaCode: zone,
    areaM2: 0, // not measured: the user selects the zone for the whole site
    sharePercent: 100,
    far: z.far,
    osrPercent: z.osrPercent,
    planName: 'Bangkok Comprehensive Plan B.E. 2556 (2013)',
    planLegalStatus: 'unknown',
    source: gazetteSource(z.article),
  }
}