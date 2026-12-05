import * as turf from '@turf/turf'
import { dropSmall, inter, type PF, type RoadFrame } from './geo'
import { EXTRA_LARGE_M2, HEIGHT_SLOPE } from './ruleset'

export type Tier = { polygon: PF; baseM: number; topM: number }

export type Volume = {
  tiers: Tier[]
  maxHeightM: number
  gfaM2: number
  limitedBy: 'height' | 'far' | 'osr' | 'cap'
}

/**
 * The space the building may fill, as stacked tiers.
 * - Setbacks: tiers use envLow while the building stays below the high-rise height and
 *   below the extra-large floor area. Otherwise the whole building uses envHigh
 *   (MR 33 Cl. 4 applies to the outermost boundary of the building).
 * - Height: tier top T needs distance from the road edge >= T/2 - roadWidth (not verified).
 * - FAR: the stack stops once its cumulative floor area reaches maxGfaM2.
 * - Open space: open space = plot - ground footprint must be >= OSR x floor area, so the
 *   floor area is also capped at (plot - ground footprint) / OSR.
 */
export function buildVolume(a: {
  envLow: PF | null
  envHigh: PF | null
  frame: RoadFrame | null
  roadWidthM: number
  maxGfaM2: number
  siteAreaM2: number
  osrPct: number
  f2fM: number
  highRiseM: number
}): Volume {
  const run = (forceHigh: boolean): Volume => {
    const tiers: Tier[] = []
    if (!a.envLow || !a.frame) {
      return { tiers, maxHeightM: 0, gfaM2: 0, limitedBy: 'height' }
    }
    const step = Math.max(2.5, a.f2fM)
    let base = 0
    let cumulative = 0
    let maxGfa = a.maxGfaM2
    let capBy: 'far' | 'osr' = 'far'
    let limitedBy: Volume['limitedBy'] = 'cap'

    for (let k = 1; k <= 40; k++) {
      const top = k * step
      const env = forceHigh || top >= a.highRiseM ? a.envHigh : a.envLow
      if (!env) {
        limitedBy = 'height'
        break
      }
      const need = Math.max(0, top / HEIGHT_SLOPE - a.roadWidthM)
      const region = need > 0 ? dropSmall(inter(env, a.frame.halfPlane(need)), 20) : env
      if (!region) {
        limitedBy = 'height'
        break
      }
      const area = turf.area(region)
      if (area <= 0) {
        limitedBy = 'height'
        break
      }
      if (k === 1 && a.osrPct > 0) {
        // The first tier is the ground footprint (tiers only get smaller with height).
        const osrCap = (a.siteAreaM2 - area) / (a.osrPct / 100)
        if (osrCap < maxGfa) {
          maxGfa = Math.max(0, osrCap)
          capBy = 'osr'
        }
      }
      const tierGfa = area * (step / a.f2fM)
      if (cumulative + tierGfa > maxGfa) {
        const h = ((maxGfa - cumulative) / tierGfa) * step
        if (h > 0.2) {
          tiers.push({ polygon: region, baseM: base, topM: base + h })
          cumulative = maxGfa
          base += h
        }
        limitedBy = capBy
        break
      }
      tiers.push({ polygon: region, baseM: base, topM: top })
      cumulative += tierGfa
      base = top
    }
    return { tiers, maxHeightM: base, gfaM2: cumulative, limitedBy }
  }

  const first = run(false)
  // An extra-large building (>= 10,000 m2) keeps the 6 m separation on every floor.
  if (first.gfaM2 >= EXTRA_LARGE_M2 && a.envHigh) return run(true)
  return first
}