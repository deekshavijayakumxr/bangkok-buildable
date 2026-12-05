
import * as turf from '@turf/turf'
import {
  bufferM,
  coveredFraction,
  diff,
  largestPart,
  type PF,
  type RoadFrame,
} from './geo'
import {
  EXTRA_LARGE_M2,
  HEIGHT_SLOPE,
  landUseFor,
  minOpenFraction,
  type Basis,
  type BuildingType,
} from './ruleset'

export type Part = {
  name: string
  polygon: PF
  baseM: number
  topM: number
  floors: number
  areaM2: number
}

export type Check = {
  id: string
  name: string
  status: 'pass' | 'fail' | 'note'
  value: string
  limit: string
  basis: Basis
  detail: string
}

export type Concept = {
  id: string
  name: string
  description: string
  parts: Part[]
  levelAreas: number[]
  floors: number
  heightM: number
  gfaM2: number
  farActual: number
  groundAreaM2: number
  coveragePct: number
  openSpaceM2: number
  requiredOpenM2: number
  netAreaM2: number
  checks: Check[]
  status: 'pass' | 'fail'
}

export type ConceptInput = {
  siteAreaM2: number
  envLow: PF | null
  envHigh: PF | null
  frame: RoadFrame | null
  roadWidthM: number
  far: number
  farBasis: Basis
  osrPct: number
  osrBasis: Basis
  buildingType: BuildingType
  zoneCode: string
  highRiseM: number
}

type Template = {
  id: string
  name: string
  description: string
  kind: 'ring' | 'solid' | 'tower'
  ringDepthM?: number
  podiumFloors?: number
  towerM2?: number
}

type TypeConfig = {
  f2fM: number
  efficiency: number
  maxLowFloors?: number
  templates: Template[]
}

const CONFIG: Record<BuildingType, TypeConfig> = {
  condominium: {
    f2fM: 3.2,
    efficiency: 0.8,
    templates: [
      {
        id: 'courtyard',
        name: 'Courtyard Block',
        kind: 'ring',
        ringDepthM: 14,
        description: 'Low-rise residential ring around an open courtyard.',
      },
      {
        id: 'podium-tower',
        name: 'Podium + Tower',
        kind: 'tower',
        podiumFloors: 4,
        towerM2: 450,
        description: 'Four-storey podium carrying a slender residential tower.',
      },
    ],
  },
  commercial: {
    f2fM: 4,
    efficiency: 0.8,
    templates: [
      {
        id: 'slab',
        name: 'Office Slab',
        kind: 'solid',
        description: 'Low-rise office floor plate filling the buildable area.',
      },
      {
        id: 'podium-tower',
        name: 'Podium + Office Tower',
        kind: 'tower',
        podiumFloors: 3,
        towerM2: 700,
        description: 'Three-storey podium with a larger-floorplate office tower.',
      },
    ],
  },
  mixed_use: {
    f2fM: 3.6,
    efficiency: 0.75,
    templates: [
      {
        id: 'podium-tower',
        name: 'Retail Podium + Tower',
        kind: 'tower',
        podiumFloors: 5,
        towerM2: 500,
        description: 'Five-storey retail podium with a tower above.',
      },
      {
        id: 'courtyard',
        name: 'Courtyard Mixed-use',
        kind: 'ring',
        ringDepthM: 16,
        description: 'Low-rise ring with retail below and units above.',
      },
    ],
  },
  hotel: {
    f2fM: 3.4,
    efficiency: 0.65,
    templates: [
      {
        id: 'courtyard',
        name: 'Courtyard Hotel',
        kind: 'ring',
        ringDepthM: 12,
        description: 'Low-rise hotel wrapped around a garden courtyard.',
      },
      {
        id: 'podium-tower',
        name: 'Podium + Hotel Tower',
        kind: 'tower',
        podiumFloors: 3,
        towerM2: 400,
        description: 'Public podium with a slim guest-room tower.',
      },
    ],
  },
  industrial: {
    f2fM: 6,
    efficiency: 0.9,
    maxLowFloors: 3,
    templates: [
      {
        id: 'shed',
        name: 'Single Shed',
        kind: 'solid',
        description: 'One large low-rise industrial shed.',
      },
      {
        id: 'ring',
        name: 'Courtyard Plant',
        kind: 'ring',
        ringDepthM: 30,
        description: 'Deep industrial ring block around a service yard.',
      },
    ],
  },
}

export function floorHeightFor(type: BuildingType): number {
  return CONFIG[type].f2fM
}

const n0 = (v: number) => Math.round(v).toLocaleString('en-US')
const n1 = (v: number) => v.toFixed(1)

function heightLimit(poly: PF, inp: ConceptInput): number {
  if (!inp.frame) return Infinity

  const distances = turf.coordAll(poly).map((c) => inp.frame!.dist(c))
  if (!distances.length) return 0

  const d = Math.min(...distances)

  return HEIGHT_SLOPE * (inp.roadWidthM + Math.max(0, d))
}

function validArea(poly: PF | null | undefined): poly is PF {
  if (!poly) return false

  const area = turf.area(poly)

  return Number.isFinite(area) && area >= 50
}

/** Shrink an envelope towards a target area. */
function shrinkToArea(env: PF, target: number): PF {
  const envArea = turf.area(env)

  if (envArea <= target) return largestPart(env)

  let lo = 0
  let hi = Math.sqrt(envArea) / 2
  let best: PF = env

  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    const b = bufferM(env, -mid)

    if (b && turf.area(b) >= target) {
      best = b
      lo = mid
    } else {
      hi = mid
    }
  }

  return largestPart(best)
}

function ringOf(
  env: PF,
  depth: number,
): { polygon: PF; courtyard: boolean } {
  const inner = bufferM(env, -depth)

  if (inner && turf.area(inner) > 60) {
    const ring = diff(env, inner)

    if (ring && turf.area(ring) > 60) {
      return { polygon: ring, courtyard: true }
    }
  }

  return { polygon: env, courtyard: false }
}

type Item = {
  part: Part
  env: PF
}

function finalise(
  inp: ConceptInput,
  cfg: TypeConfig,
  tpl: Template,
  items: Item[],
  description: string,
): Concept | null {
  if (!items.length || !(inp.siteAreaM2 > 0)) return null

  for (const { part } of items) {
    if (
      !validArea(part.polygon) ||
      !Number.isFinite(part.topM) ||
      !Number.isFinite(part.baseM) ||
      part.topM <= part.baseM ||
      part.floors < 1
    ) {
      return null
    }
  }

  const levelAreas: number[] = []

  for (const { part } of items) {
    for (let i = 0; i < part.floors; i++) {
      levelAreas.push(part.areaM2)
    }
  }

  const gfa = levelAreas.reduce((s, a) => s + a, 0)
  const sumOfParts = items.reduce(
    (s, { part }) => s + part.floors * part.areaM2,
    0,
  )

  const topM = Math.max(...items.map(({ part }) => part.topM))
  const ground = items[0].part.areaM2
  const open = inp.siteAreaM2 - ground
  const requiredOpen = (inp.osrPct / 100) * gfa
  const maxGfa = inp.far * inp.siteAreaM2

  let worst = { slack: Infinity, top: 0, limit: Infinity }

  for (const { part } of items) {
    const limit = heightLimit(part.polygon, inp)
    const slack = limit - part.topM

    if (slack < worst.slack) {
      worst = { slack, top: part.topM, limit }
    }
  }

  const setbackFraction = Math.min(
    ...items.map(({ part, env }) => coveredFraction(part.polygon, env)),
  )

  const landUse = landUseFor(inp.zoneCode, inp.buildingType)
  const maxLevel = Math.max(...levelAreas)
  const isHighRise = topM >= inp.highRiseM
  const isExtraLarge =
    gfa >= EXTRA_LARGE_M2 || maxLevel >= EXTRA_LARGE_M2

  const qualifies = isHighRise || isExtraLarge

  const separationFraction =
    qualifies && inp.envHigh
      ? Math.min(
          ...items.map(({ part }) =>
            coveredFraction(part.polygon, inp.envHigh!),
          ),
        )
      : qualifies
        ? 0
        : 1

  const openFrac = minOpenFraction(inp.buildingType)
  const openNeeded = Math.max(
    requiredOpen,
    isHighRise ? openFrac * inp.siteAreaM2 : 0,
  )

  const openPct =
    inp.siteAreaM2 > 0 ? (open / inp.siteAreaM2) * 100 : 0

  const checks: Check[] = [
    {
      id: 'far',
      name: 'Floor area ratio',
      status: gfa <= maxGfa + 0.5 ? 'pass' : 'fail',
      value: `${n0(gfa)} m² (${(gfa / inp.siteAreaM2).toFixed(2)} : 1)`,
      limit: `${n0(maxGfa)} m² (${inp.far} : 1)`,
      basis: inp.farBasis,
      detail:
        'Gross floor area is the sum of every floor slab. No FAR exemptions or bonuses are applied.',
    },
    {
      id: 'osr',
      name: 'Open space ratio',
      status: open >= requiredOpen - 0.5 ? 'pass' : 'fail',
      value: `${n0(open)} m² open`,
      limit: `≥ ${n0(requiredOpen)} m² (${inp.osrPct}% of floor area)`,
      basis: inp.osrBasis,
      detail:
        'Open space = plot area minus the ground-floor footprint.',
    },
    {
      id: 'open30',
      name: 'Open space, high-rise rule',
      status: !isHighRise
        ? 'note'
        : open >= openFrac * inp.siteAreaM2 - 0.5
          ? 'pass'
          : 'fail',
      value: !isHighRise
        ? 'Not high-rise'
        : `${openPct.toFixed(0)}% of plot uncovered`,
      limit: `≥ ${Math.round(openFrac * 100)}% of plot (high-rise)`,
      basis: 'not-verified',
      detail:
        'Working assumption based on a thesis summary; verify against the applicable primary regulation.',
    },
    {
      id: 'planting',
      name: 'Planted area inside the open space',
      status: 'note',
      value: `≥ ${n0(openNeeded * 0.5)} m² planted`,
      limit: '≥ 50% of the required open space',
      basis: inp.osrBasis === 'verified' ? 'verified' : 'not-verified',
      detail:
        'Planting layout is not modelled. This is the indicative area that would need to be planted.',
    },
    {
      id: 'height',
      name: 'Height vs road width',
      status: worst.slack >= -0.01 ? 'pass' : 'fail',
      value: `${n1(worst.top)} m`,
      limit: Number.isFinite(worst.limit)
        ? `≤ ${n1(worst.limit)} m`
        : 'no road edge set',
      basis: 'not-verified',
      detail:
        `Working height assumption: ${HEIGHT_SLOPE} × (road width + distance from road edge).`,
    },
    {
      id: 'setbacks',
      name: 'Setbacks',
      status: setbackFraction >= 0.99 ? 'pass' : 'fail',
      value: `${(setbackFraction * 100).toFixed(1)}% inside envelope`,
      limit: '100% inside',
      basis: 'user',
      detail:
        'Every part of the massing must sit inside its setback envelope.',
    },
    {
      id: 'separation',
      name: 'High-rise / extra-large separation',
      status: !qualifies
        ? 'note'
        : separationFraction >= 0.99
          ? 'pass'
          : 'fail',
      value: !qualifies
        ? 'Not high-rise or extra-large'
        : `${(separationFraction * 100).toFixed(1)}% inside`,
      limit: '≥ 6 m from other land and public roads',
      basis: 'verified',
      detail:
        'Ministerial Regulation No. 33 (B.E. 2535), Cl. 4, as amended. The separation envelope is treated as an input and must be verified for the site.',
    },
    {
      id: 'sum',
      name: 'Floor areas add up',
      status: Math.abs(gfa - sumOfParts) < 0.5 ? 'pass' : 'fail',
      value: `${levelAreas.length} levels = ${n0(gfa)} m²`,
      limit: `Σ parts = ${n0(sumOfParts)} m²`,
      basis: 'computed',
      detail:
        'Per-level areas summed against floors multiplied by each part footprint.',
    },
    {
      id: 'use',
      name: 'Land use',
      status: 'note',
      value: `${landUse.replace('_', ' ')} (unverified)`,
      limit: `zone ${inp.zoneCode || 'unknown'}`,
      basis: 'not-verified',
      detail:
        'The zone category does not establish that every proposed use is permitted.',
    },
    {
      id: 'net',
      name: 'Net saleable / lettable',
      status: 'note',
      value: `${n0(gfa * cfg.efficiency)} m²`,
      limit: `${Math.round(cfg.efficiency * 100)}% efficiency`,
      basis: 'assumed',
      detail:
        'Indicative efficiency assumption for this building type.',
    },
  ]

  return {
    id: tpl.id,
    name: tpl.name,
    description,
    parts: items.map((i) => i.part),
    levelAreas,
    floors: levelAreas.length,
    heightM: topM,
    gfaM2: gfa,
    farActual: gfa / inp.siteAreaM2,
    groundAreaM2: ground,
    coveragePct: (ground / inp.siteAreaM2) * 100,
    openSpaceM2: open,
    requiredOpenM2: requiredOpen,
    netAreaM2: gfa * cfg.efficiency,
    checks,
    status: checks.some((c) => c.status === 'fail') ? 'fail' : 'pass',
  }
}

function buildLowRise(
  inp: ConceptInput,
  cfg: TypeConfig,
  tpl: Template,
  useHigh = false,
): Concept | null {
  const env = useHigh ? inp.envHigh : inp.envLow

  if (!validArea(env)) return null

  const shape =
    tpl.kind === 'ring'
      ? ringOf(env, tpl.ringDepthM ?? 14)
      : { polygon: env, courtyard: false }

  const area = turf.area(shape.polygon)

  if (!Number.isFinite(area) || area < 50) return null

  const lowCap =
    cfg.maxLowFloors ??
    Math.max(1, Math.floor((inp.highRiseM - 0.01) / cfg.f2fM))

  const heightCap = Math.min(
    lowCap * cfg.f2fM,
    heightLimit(shape.polygon, inp),
  )

  const byHeight = Math.floor(heightCap / cfg.f2fM + 1e-9)
  const byFar = Math.floor((inp.far * inp.siteAreaM2) / area + 1e-9)

  const open = inp.siteAreaM2 - area

  const byOsr =
    inp.osrPct > 0
      ? Math.floor(open / ((inp.osrPct / 100) * area) + 1e-9)
      : 999

  const floors = Math.min(byHeight, byFar, byOsr)

  if (!Number.isFinite(floors) || floors < 1) return null

  const part: Part = {
    name: shape.courtyard ? 'Courtyard block' : 'Main block',
    polygon: shape.polygon,
    baseM: 0,
    topM: floors * cfg.f2fM,
    floors,
    areaM2: area,
  }

  const description =
    tpl.kind === 'ring' && !shape.courtyard
      ? `${tpl.description} A solid block is shown because the plot cannot accommodate a courtyard of the specified depth.`
      : tpl.description

  return finalise(inp, cfg, tpl, [{ part, env }], description)
}

function buildTower(
  inp: ConceptInput,
  cfg: TypeConfig,
  tpl: Template,
): Concept | null {
  const high = inp.envHigh

  if (!validArea(high)) return null

  const maxFootprint =
    inp.siteAreaM2 * (1 - minOpenFraction(inp.buildingType))

  const low =
    turf.area(high) > maxFootprint
      ? shrinkToArea(high, maxFootprint)
      : high

  const tower = shrinkToArea(low, tpl.towerM2 ?? 450)

  const podiumArea = turf.area(low)
  const towerArea = turf.area(tower)

  if (
    podiumArea < 100 ||
    towerArea < 80 ||
    towerArea > podiumArea + 0.5
  ) {
    return null
  }

  // The tower should have a recognisably smaller floor plate.
  if (towerArea >= podiumArea * 0.98) return null

  const maxGfa = inp.far * inp.siteAreaM2
  const open = inp.siteAreaM2 - podiumArea

  const lowCap = Math.floor(
    (inp.highRiseM - 0.01) / cfg.f2fM,
  )

  const podiumByHeight = Math.floor(
    heightLimit(low, inp) / cfg.f2fM + 1e-9,
  )

  const p = Math.min(
    tpl.podiumFloors ?? 3,
    lowCap,
    podiumByHeight,
  )

  if (p < 1) return null

  const totalByHeight = Math.min(
    80,
    Math.floor(heightLimit(tower, inp) / cfg.f2fM + 1e-9),
  )

  const byFar = Math.floor(
    (maxGfa - p * podiumArea) / towerArea + 1e-9,
  )

  const osrGfaCap =
    inp.osrPct > 0
      ? open / (inp.osrPct / 100)
      : Infinity

  const byOsr = Math.floor(
    (osrGfaCap - p * podiumArea) / towerArea + 1e-9,
  )

  const t = Math.min(
    totalByHeight - p,
    byFar,
    byOsr,
  )

  if (!Number.isFinite(t) || t < 2) return null

  const podium: Part = {
    name: 'Podium',
    polygon: low,
    baseM: 0,
    topM: p * cfg.f2fM,
    floors: p,
    areaM2: podiumArea,
  }

  const towerPart: Part = {
    name: 'Tower',
    polygon: tower,
    baseM: p * cfg.f2fM,
    topM: (p + t) * cfg.f2fM,
    floors: t,
    areaM2: towerArea,
  }

  return finalise(
    inp,
    cfg,
    tpl,
    [
      { part: podium, env: low },
      { part: towerPart, env: high },
    ],
    tpl.description,
  )
}

export function generateConcepts(inp: ConceptInput): Concept[] {
  if (
    !inp.envLow ||
    !(inp.siteAreaM2 > 0) ||
    !Number.isFinite(inp.siteAreaM2) ||
    !Number.isFinite(inp.far) ||
    inp.far <= 0 ||
    !Number.isFinite(inp.osrPct) ||
    inp.osrPct < 0
  ) {
    return []
  }

  const cfg = CONFIG[inp.buildingType]

  if (!cfg) return []

  const out: Concept[] = []

  for (const tpl of cfg.templates) {
    try {
      let concept: Concept | null = null

      if (tpl.kind === 'tower') {
        concept = buildTower(inp, cfg, tpl)
      } else {
        concept = buildLowRise(inp, cfg, tpl)

        // Extra-large concepts must be regenerated inside the
        // high-rise separation envelope. Do not keep an invalid
        // original concept if the stricter envelope is unavailable.
        if (
          concept &&
          (
            concept.gfaM2 >= EXTRA_LARGE_M2 ||
            Math.max(...concept.levelAreas) >= EXTRA_LARGE_M2
          )
        ) {
          concept = buildLowRise(inp, cfg, tpl, true)
        }
      }

      if (!concept) continue

      // Avoid returning duplicate IDs or malformed results.
      if (out.some((existing) => existing.id === concept!.id)) continue

      if (
        !Number.isFinite(concept.gfaM2) ||
        !Number.isFinite(concept.heightM) ||
        !Number.isFinite(concept.farActual)
      ) {
        continue
      }

      out.push(concept)
    } catch (error) {
      console.warn(
        `Concept generation failed for ${tpl.id}:`,
        error,
      )
    }
  }

  return out
}
