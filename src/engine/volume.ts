
import * as turf from '@turf/turf'
import { dropSmall, inter, type PF, type RoadFrame } from './geo'
import { EXTRA_LARGE_M2, HEIGHT_SLOPE } from './ruleset'

export type Tier = {
  polygon: PF
  baseM: number
  topM: number
}

export type Volume = {
  tiers: Tier[]
  /** Height of the generated massing stack, not a statutory maximum height. */
  maxHeightM: number
  gfaM2: number
  limitedBy: 'height' | 'far' | 'osr' | 'cap'
}

/**
 * Builds a conceptual stack of floor plates.
 *
 * The road-distance height formula is an unverified working assumption.
 * A high-rise or extra-large candidate is recalculated using envHigh for
 * the entire building, rather than mixing low-rise and high-rise envelopes.
 *
 * maxHeightM is the height achieved by this generated stack. It is not
 * a confirmed legal height limit.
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
      return {
        tiers,
        maxHeightM: 0,
        gfaM2: 0,
        limitedBy: 'height',
      }
    }

    if (forceHigh && !a.envHigh) {
      return {
        tiers,
        maxHeightM: 0,
        gfaM2: 0,
        limitedBy: 'height',
      }
    }

    const step = Math.max(2.5, a.f2fM)
    let base = 0
    let cumulative = 0
    let maxGfa = Math.max(0, a.maxGfaM2)
    let capBy: 'far' | 'osr' = 'far'
    let limitedBy: Volume['limitedBy'] = 'cap'

    for (let k = 1; k <= 40; k++) {
      const top = k * step
      const env = forceHigh
        ? a.envHigh
        : top >= a.highRiseM
          ? a.envHigh
          : a.envLow

      if (!env) {
        limitedBy = 'height'
        break
      }

      // Assumed formula: height <= 2 x (road width + distance inward).
      const requiredDistance = Math.max(
        0,
        top / HEIGHT_SLOPE - a.roadWidthM,
      )

      const region =
        requiredDistance > 0
          ? dropSmall(
              inter(env, a.frame.halfPlane(requiredDistance)),
              20,
            )
          : env

      if (!region) {
        limitedBy = 'height'
        break
      }

      const area = turf.area(region)

      if (!Number.isFinite(area) || area <= 0) {
        limitedBy = 'height'
        break
      }

      // The first tier is the ground footprint.
      if (k === 1 && a.osrPct > 0) {
        const openSpace = Math.max(0, a.siteAreaM2 - area)
        const osrCap = openSpace / (a.osrPct / 100)

        if (osrCap < maxGfa) {
          maxGfa = Math.max(0, osrCap)
          capBy = 'osr'
        }
      }

      const tierGfa = area * (step / a.f2fM)

      if (cumulative + tierGfa > maxGfa) {
        const remaining = Math.max(0, maxGfa - cumulative)
        const partialHeight =
          tierGfa > 0 ? (remaining / tierGfa) * step : 0

        if (partialHeight > 0.2) {
          tiers.push({
            polygon: region,
            baseM: base,
            topM: base + partialHeight,
          })

          cumulative += (partialHeight / step) * tierGfa
          base += partialHeight
        }

        limitedBy = capBy
        break
      }

      tiers.push({
        polygon: region,
        baseM: base,
        topM: top,
      })

      cumulative += tierGfa
      base = top
    }

    return {
      tiers,
      maxHeightM: base,
      gfaM2: cumulative,
      limitedBy,
    }
  }

  // First evaluate the candidate using the ordinary envelope below the
  // high-rise threshold and the high-rise envelope above that threshold.
  const first = run(false)

  // If the resulting building qualifies as high-rise or extra-large,
  // recalculate the complete building using the high-rise envelope.
  const qualifiesAsHighRise =
    first.maxHeightM >= a.highRiseM ||
    first.gfaM2 >= EXTRA_LARGE_M2

  if (qualifiesAsHighRise) {
    return run(true)
  }

  return first
}
