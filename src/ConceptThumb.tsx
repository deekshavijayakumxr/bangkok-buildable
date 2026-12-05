import { useMemo, type ReactNode } from 'react'
import * as turf from '@turf/turf'
import type { Feature, Polygon } from 'geojson'
import type { Concept } from './engine/concepts'
import { makeLocal, polygonsOf, type PF } from './engine/geo'

type P2 = [number, number]
type Props = { concept: Concept; plot: Feature<Polygon> | null; env: PF | null }

const W = 300
const H = 175
const PAD = 14
const K = 0.866

const pathOf = (rings: P2[][]): string =>
  rings.map((r) => 'M' + r.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L') + 'Z').join(' ')

type Side = { depth: number; d: string; light: number; windows: string }

function draw(concept: Concept, plot: Feature<Polygon>, env: PF | null): ReactNode {
  const local = makeLocal(turf.centroid(plot).geometry.coordinates)
  const iso = (c: number[], z: number): P2 => {
    const [x, y] = local.toXY(c)
    return [(x - y) * K, (x + y) * 0.5 - z * 0.9]
  }

  // Collect every projected point to fit the drawing into the viewBox.
  const all: P2[] = []
  for (const c of plot.geometry.coordinates[0]) all.push(iso(c, 0))
  for (const part of concept.parts) {
    for (const poly of polygonsOf(part.polygon)) {
      for (const ring of poly.geometry.coordinates) {
        for (const c of ring) {
          all.push(iso(c, part.baseM))
          all.push(iso(c, part.topM))
        }
      }
    }
  }
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const s = Math.min((W - 2 * PAD) / Math.max(1, maxX - minX), (H - 2 * PAD) / Math.max(1, maxY - minY))
  const ox = (W - (maxX - minX) * s) / 2
  const oy = (H - (maxY - minY) * s) / 2
  const tf = (p: P2): P2 => [ox + (p[0] - minX) * s, oy + (p[1] - minY) * s]
  const proj = (c: number[], z: number): P2 => tf(iso(c, z))

  const nodes: ReactNode[] = []

  nodes.push(
    <path key="plot" d={pathOf([plot.geometry.coordinates[0].map((c) => proj(c, 0))])} fill="#dfe8e2" stroke="#9db3a6" strokeWidth={1} />,
  )
  if (env) {
    polygonsOf(env).forEach((poly, i) => {
      nodes.push(
        <path
          key={`env-${i}`}
          d={pathOf(poly.geometry.coordinates.map((r) => r.map((c) => proj(c, 0))))}
          fill="rgba(34,197,94,0.18)"
          stroke="#16a34a"
          strokeWidth={1}
          strokeDasharray="3 2"
          fillRule="evenodd"
        />,
      )
    })
  }

  // Soft ground shadow, drawn before the walls so the building sits on it.
  concept.parts.forEach((part, pi) => {
    const dx = part.topM * s * 0.16
    const dy = part.topM * s * 0.06
    for (const poly of polygonsOf(part.polygon)) {
      const rings = poly.geometry.coordinates.map((ring) =>
        ring.map((c): P2 => {
          const q = proj(c, 0)
          return [q[0] + dx, q[1] + dy]
        }),
      )
      nodes.push(
        <path key={`sh-${pi}`} d={pathOf(rings)} fill="rgba(20,40,30,0.14)" fillRule="evenodd" />,
      )
    }
  })

  concept.parts.forEach((part, pi) => {
    const isTower = part.name === 'Tower'
    const hue = isTower ? 215 : 38
    const sat = isTower ? 14 : 22
    const floorH = (part.topM - part.baseM) / Math.max(1, part.floors)
    const sides: Side[] = []
    const tops: P2[][] = []

    for (const poly of polygonsOf(part.polygon)) {
      for (const ring of poly.geometry.coordinates) {
        tops.push(ring.map((c) => proj(c, part.topM)))
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i]
          const b = ring[i + 1]
          const [ax, ay] = local.toXY(a)
          const [bx, by] = local.toXY(b)
          const ang = Math.atan2(by - ay, bx - ax)
          const shade = 0.5 + 0.5 * Math.sin(ang)

          // One band of "glass" per floor, inset from the wall edges.
          const quads: P2[][] = []
          if (Math.hypot(bx - ax, by - ay) >= 3) {
            const t0 = 0.06
            const t1 = 0.94
            const a2 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0]
            const b2 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1]
            for (let k = 0; k < part.floors; k++) {
              const z0 = part.baseM + k * floorH + floorH * 0.24
              const z1 = part.baseM + k * floorH + floorH * 0.72
              quads.push([proj(a2, z0), proj(b2, z0), proj(b2, z1), proj(a2, z1)])
            }
          }

          sides.push({
            depth: (ax + bx + ay + by) / 2,
            d: pathOf([[proj(a, part.baseM), proj(b, part.baseM), proj(b, part.topM), proj(a, part.topM)]]),
            light: 66 + 20 * shade,
            windows: quads.length > 0 ? pathOf(quads) : '',
          })
        }
      }
    }
    sides.sort((p, q) => p.depth - q.depth)
    sides.forEach((sd, i) => {
      nodes.push(
        <path
          key={`s-${pi}-${i}`}
          d={sd.d}
          fill={`hsl(${hue} ${sat}% ${sd.light}%)`}
          stroke="rgba(0,0,0,0.18)"
          strokeWidth={0.5}
        />,
      )
      if (sd.windows) {
        nodes.push(
          <path
            key={`w-${pi}-${i}`}
            d={sd.windows}
            fill={`hsl(207 42% ${Math.max(30, sd.light - 34)}%)`}
            fillOpacity={0.85}
          />,
        )
      }
    })
    nodes.push(
      <path
        key={`t-${pi}`}
        d={pathOf(tops)}
        fill={`hsl(${hue} ${sat}% 96%)`}
        stroke="rgba(0,0,0,0.28)"
        strokeWidth={0.8}
        fillRule="evenodd"
      />,
    )
  })

  return <>{nodes}</>
}

export default function ConceptThumb({ concept, plot, env }: Props) {
  const art = useMemo(() => (plot ? draw(concept, plot, env) : null), [concept, plot, env])
  if (!art) return null
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="thumb" role="img" aria-label={`${concept.name} massing`}>
      {art}
    </svg>
  )
}