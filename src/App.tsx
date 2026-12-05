
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react'
import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import * as turf from '@turf/turf'
import type { Feature, FeatureCollection, GeoJSON, Polygon } from 'geojson'
import { validatePlotCoordinates } from './engine/geometry'
import { calculateEnvelope, edgeSetbacks } from './engine/envelope'
import { buildVolume } from './engine/volume'
import { floorHeightFor, generateConcepts, type Concept } from './engine/concepts'
import { getRules2013, type BrownZoneCode } from './engine/rules2013'
import { bufferM, inter, makeLocal, makeRoadFrame, type Coord, type PF } from './engine/geo'
import {
  BASIS_LABEL,
  BUILDING_TYPES,
  EXTRA_LARGE_M2,
  FALLBACK_FAR,
  FALLBACK_OSR,
  HEIGHT_SLOPE,
  HIGH_RISE_M,
  HIGH_RISE_SEPARATION_M,
  isBuildingType,
  type Basis,
  type BuildingType,
} from './engine/ruleset'
import ConceptThumb from './ConceptThumb'
import { Icon } from './Icons'
import 'maplibre-gl/dist/maplibre-gl.css'
import './App.css'

maplibregl.setWorkerUrl(workerUrl)

type ZoningResult = {
  code: string
  description: string
  area: number
  share: number
  far: number | null
  osr: number | null
  requirementsLink: string | null
  areaCode: string
}

type ArcGISResponse = {
  features?: Feature[]
  error?: { message?: string }
  exceededTransferLimit?: boolean
}

type OverlayStatus = 'loading' | 'loaded' | 'partial' | 'error'
type ViewMode = '2d' | '3d'
type Basemap = 'map' | 'satellite'
type RuleSet = 'law2013' | 'draft'
type RoadHint = { name: string; cls: string; widthM: number }

const BMA_QUERY_URL =
  'https://cpudgiapp.bangkok.go.th/arcgis/rest/services/Plan4BKK/Comprehensiveplan4_15day/MapServer/1/query'

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }
const SAMPLE_CENTER: Coord = [100.47294, 13.759074]
const STORAGE_KEY = 'bangkok-buildable-v3'

// The three brown (high-density residential) zones whose FAR and OSR were read from the
// 2013 Bangkok Comprehensive Plan regulation.
const BROWN_ZONES: BrownZoneCode[] = ['ย.8', 'ย.9', 'ย.10']

const zoneLabel = (z: BrownZoneCode): string => {
  const rules = getRules2013(z)
  const f = rules.find((r) => r.category === 'far')?.value
  const o = rules.find((r) => r.category === 'osr')?.value
  return `${z} · FAR ${f} · OSR ${o}%`
}

const lawSource = (
  rule: { source: { title: string; provision: string | null } | null } | null,
): string | undefined =>
  rule?.source ? `${rule.source.title}, ${rule.source.provision ?? ''}` : undefined

// Rough carriageway widths by OpenMapTiles road class. ASSUMED; the user can override.
const ROAD_WIDTHS: Record<string, number> = {
  motorway: 28,
  trunk: 24,
  primary: 20,
  secondary: 16,
  tertiary: 12,
  minor: 8,
  service: 6,
}

const PRESETS: { id: string; label: string; pts: [number, number][] }[] = [
  { id: 'sample', label: 'Sample plot (~2,000 m²)', pts: [[-22, -24], [26, -18], [20, 22], [-26, 20]] },
  { id: 'rect', label: 'Rectangle 30 × 60 m', pts: [[-15, -30], [15, -30], [15, 30], [-15, 30]] },
  { id: 'l', label: 'L-shaped plot', pts: [[-25, -25], [25, -25], [25, 0], [0, 0], [0, 25], [-25, 25]] },
  { id: 'u', label: 'U-shaped plot (concave)', pts: [[-30, -20], [30, -20], [30, 25], [12, 25], [12, 0], [-12, 0], [-12, 25], [-30, 25]] },
  { id: 'tri', label: 'Triangle', pts: [[-30, -20], [30, -20], [0, 35]] },
  { id: 'trap', label: 'Irregular quadrilateral', pts: [[-30, -25], [28, -20], [18, 28], [-22, 22]] },
  { id: 'sliver', label: 'Narrow sliver 10 × 90 m', pts: [[-5, -45], [5, -45], [5, 45], [-5, 45]] },
  { id: 'small', label: 'Tiny plot 12 × 15 m', pts: [[-6, -7.5], [6, -7.5], [6, 7.5], [-6, 7.5]] },
]

type Saved = Partial<{
  coordinates: Coord[]
  plotComplete: boolean
  roadFacingEdge: number | null
  roadWidthM: number
  sideM: number
  roadM: number
  highSideM: number
  buildingType: BuildingType
  farOverride: number | null
  osrOverride: number | null
  ruleSet: RuleSet
  zone2013: BrownZoneCode
}>

function loadSaved(): Saved {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const d = JSON.parse(raw) as Saved
    const okCoords =
      Array.isArray(d.coordinates) &&
      d.coordinates.every(
        (c) =>
          Array.isArray(c) &&
          c.length === 2 &&
          Number.isFinite(c[0]) &&
          Number.isFinite(c[1]),
      )
    return {
      ...d,
      coordinates: okCoords ? d.coordinates : undefined,
      buildingType: isBuildingType(d.buildingType) ? d.buildingType : undefined,
      ruleSet: d.ruleSet === 'draft' ? 'draft' : 'law2013',
      zone2013: BROWN_ZONES.includes(d.zone2013 as BrownZoneCode) ? d.zone2013 : undefined,
    }
  } catch {
    return {}
  }
}

function setSource(map: maplibregl.Map | null, id: string, data: GeoJSON) {
  const src = map?.getSource(id) as maplibregl.GeoJSONSource | undefined
  src?.setData(data)
}

function longestEdge(coords: Coord[]): number {
  let best = 0
  let bestLen = -1
  coords.forEach((c, i) => {
    const len = turf.distance(c, coords[(i + 1) % coords.length], { units: 'meters' })
    if (len > bestLen) {
      bestLen = len
      best = i
    }
  })
  return best
}

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const fmt0 = (v: number) => Math.round(v).toLocaleString('en-US')

const checkStatus = (c: Concept, id: string): 'pass' | 'fail' | 'note' =>
  c.checks.find((x) => x.id === id)?.status ?? 'note'

function Tick({ status }: { status: 'pass' | 'fail' | 'note' }) {
  return (
    <span className={`tick ${status}`}>
      <Icon name={status === 'pass' ? 'check' : status === 'fail' ? 'cross' : 'info'} size={12} />
    </span>
  )
}

function App() {
  const [saved] = useState<Saved>(loadSaved)

  const mapContainer = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const coordsRef = useRef<Coord[]>(saved.coordinates ?? [])
  const drawingRef = useRef(false)
  const completeRef = useRef(false)
  const dragRef = useRef<number | null>(null)
  const movedRef = useRef(false)
  const zoningReqRef = useRef(0)
  const overlayReqRef = useRef(0)
  const initRef = useRef(false)
  const viewRef = useRef<ViewMode>('3d')
  const appliedViewRef = useRef<ViewMode | null>(null)

  const [viewMode, setViewMode] = useState<ViewMode>('3d')
  const [basemap, setBasemap] = useState<Basemap>('satellite')
  const [showCompare, setShowCompare] = useState(false)
  const [isDrawing, setIsDrawing] = useState(false)
  const [coordinates, setCoordinates] = useState<Coord[]>(saved.coordinates ?? [])
  const [plotComplete, setPlotComplete] = useState(
    Boolean(saved.plotComplete) && (saved.coordinates?.length ?? 0) >= 3,
  )
  const [mapLoaded, setMapLoaded] = useState(false)

  const [buildingType, setBuildingType] = useState<BuildingType>(
    saved.buildingType ?? 'condominium',
  )
  const [ruleSet, setRuleSet] = useState<RuleSet>(saved.ruleSet ?? 'law2013')
  const [zone2013, setZone2013] = useState<BrownZoneCode>(saved.zone2013 ?? 'ย.10')
  const [selectedConceptId, setSelectedConceptId] = useState('')
  const [roadFacingEdge, setRoadFacingEdge] = useState<number | null>(
    saved.roadFacingEdge ?? null,
  )
  const [roadWidthM, setRoadWidthM] = useState(saved.roadWidthM ?? 12)
  const [roadHint, setRoadHint] = useState<RoadHint | null>(null)
  const [sideM, setSideM] = useState(saved.sideM ?? 3)
  const [roadM, setRoadM] = useState(saved.roadM ?? 6)
  const [highSideM, setHighSideM] = useState(Math.max(HIGH_RISE_SEPARATION_M, saved.highSideM ?? HIGH_RISE_SEPARATION_M))
  const [farOverride, setFarOverride] = useState<number | null>(saved.farOverride ?? null)
  const [osrOverride, setOsrOverride] = useState<number | null>(saved.osrOverride ?? null)

  const [showSetbacks, setShowSetbacks] = useState(true)
  const [showVolume, setShowVolume] = useState(true)
  const [showConcept, setShowConcept] = useState(true)

  const [zoningLoading, setZoningLoading] = useState(false)
  const [zoningError, setZoningError] = useState<string | null>(null)
  const [zoningResults, setZoningResults] = useState<ZoningResult[]>([])
  const [overlayStatus, setOverlayStatus] = useState<OverlayStatus>('loading')
  const [overlayMessage, setOverlayMessage] = useState('Loading draft zoning layer…')

  useEffect(() => {
    drawingRef.current = isDrawing
  }, [isDrawing])
  useEffect(() => {
    completeRef.current = plotComplete
  }, [plotComplete])
  useEffect(() => {
    viewRef.current = viewMode
  }, [viewMode])

  // ---------- persistence ----------
  useEffect(() => {
    try {
      const data: Saved = {
        coordinates,
        plotComplete,
        roadFacingEdge,
        roadWidthM,
        sideM,
        roadM,
        highSideM,
        buildingType,
        farOverride,
        osrOverride,
        ruleSet,
        zone2013,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    } catch {
      /* storage unavailable: ignore */
    }
  }, [
    coordinates,
    plotComplete,
    roadFacingEdge,
    roadWidthM,
    sideM,
    roadM,
    highSideM,
    buildingType,
    farOverride,
    osrOverride,
    ruleSet,
    zone2013,
  ])

  const fitTo = useCallback((coords: Coord[]) => {
    const map = mapRef.current
    if (!map || coords.length < 2) return
    const [minX, minY, maxX, maxY] = turf.bbox(turf.multiPoint(coords))
    map.fitBounds(
      [
        [minX, minY],
        [maxX, maxY],
      ],
      {
        padding: { top: 110, bottom: 110, left: 110, right: 110 },
        maxZoom: 18.5,
        duration: 700,
        pitch: viewRef.current === '3d' ? 62 : 0,
        bearing: viewRef.current === '3d' ? -25 : 0,
      },
    )
  }, [])

  // ---------- draft-plan zoning lookup for the plot (reference only) ----------
  const lookupZoning = useCallback(async (polygon: Feature<Polygon>) => {
    const requestId = ++zoningReqRef.current
    setZoningLoading(true)
    try {
      const rewound = turf.rewind(polygon, { reverse: false }) as Feature<Polygon>
      const params = new URLSearchParams({
        where: '1=1',
        geometry: JSON.stringify({
          rings: rewound.geometry.coordinates,
          spatialReference: { wkid: 4326 },
        }),
        geometryType: 'esriGeometryPolygon',
        inSR: '4326',
        spatialRel: 'esriSpatialRelIntersects',
        outFields: 'DES_NEW,LP_DESCRIP,LUP_CODE,FAR,OSR,LINK',
        returnGeometry: 'true',
        outSR: '4326',
        geometryPrecision: '6',
        resultRecordCount: '100',
        f: 'geojson',
      })
      const response = await fetch(`${BMA_QUERY_URL}?${params.toString()}`)
      if (!response.ok) throw new Error(`GIS service returned HTTP ${response.status}.`)
      const data = (await response.json()) as ArcGISResponse
      if (data.error) throw new Error(data.error.message || 'The GIS query failed.')
      if (requestId !== zoningReqRef.current) return

      const plotArea = turf.area(polygon)
      const grouped = new Map<string, ZoningResult>()

      for (const feature of data.features ?? []) {
        if (
          !feature.geometry ||
          (feature.geometry.type !== 'Polygon' && feature.geometry.type !== 'MultiPolygon')
        ) {
          continue
        }
        const p = (feature.properties ?? {}) as Record<string, unknown>
        const code = String(p.DES_NEW ?? '').trim()
        const description = String(p.LP_DESCRIP ?? 'Unclassified area')
        if (code === 'ถนน' || description.trim() === 'ถนน') continue

        const piece = inter(polygon, feature as PF)
        if (!piece) continue
        const pieceArea = turf.area(piece)
        if (!Number.isFinite(pieceArea) || pieceArea <= 0) continue

        const areaCode = String(p.LUP_CODE ?? 'Not provided')
        const key = `${code}-${areaCode}`
        const far = toNum(p.FAR)
        const osr = toNum(p.OSR)
        const existing = grouped.get(key)
        if (existing) {
          existing.area += pieceArea
          existing.share = Math.min(100, (existing.area / plotArea) * 100)
          if (existing.far !== far) existing.far = null
          if (existing.osr !== osr) existing.osr = null
        } else {
          grouped.set(key, {
            code: code || 'Not provided',
            areaCode,
            description,
            area: pieceArea,
            share: Math.min(100, (pieceArea / plotArea) * 100),
            far,
            osr,
            requirementsLink: p.LINK ? String(p.LINK) : null,
          })
        }
      }

      const sorted = Array.from(grouped.values()).sort((a, b) => b.area - a.area)
      setZoningResults(sorted)
      setZoningError(
        sorted.length === 0
          ? 'No draft-plan zoning polygon was returned for this plot.'
          : data.exceededTransferLimit
            ? 'The GIS service limited the returned features; coverage may be incomplete.'
            : null,
      )
    } catch (error) {
      if (requestId !== zoningReqRef.current) return
      setZoningError(
        error instanceof Error && error.message.includes('Failed to fetch')
          ? 'Could not reach the BMA draft-plan GIS service (network or CORS).'
          : error instanceof Error
            ? error.message
            : 'Draft-plan zoning lookup failed.',
      )
    } finally {
      if (requestId === zoningReqRef.current) setZoningLoading(false)
    }
  }, [])

  // ---------- map initialisation (once) ----------
  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return

    const map = new maplibregl.Map({
      container: mapContainer.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: SAMPLE_CENTER,
      zoom: 16,
      pitch: 0,
      maxPitch: 75,
    })
    mapRef.current = map
    map.addControl(new maplibregl.NavigationControl(), 'top-right')
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right')
    map.doubleClickZoom.disable()

    let overlayTimer = 0
    const loadOverlay = async () => {
      if (!map.getSource('zoning-overlay')) return
      const requestId = ++overlayReqRef.current
      setOverlayStatus('loading')
      setOverlayMessage('Loading draft zoning polygons…')
      try {
        const b = map.getBounds()
        const params = new URLSearchParams({
          where: '1=1',
          geometry: JSON.stringify({
            xmin: b.getWest(),
            ymin: b.getSouth(),
            xmax: b.getEast(),
            ymax: b.getNorth(),
            spatialReference: { wkid: 4326 },
          }),
          geometryType: 'esriGeometryEnvelope',
          inSR: '4326',
          spatialRel: 'esriSpatialRelIntersects',
          outFields: 'DES_NEW,LP_DESCRIP,LUP_CODE,FAR,OSR',
          returnGeometry: 'true',
          outSR: '4326',
          geometryPrecision: '5',
          resultRecordCount: '1000',
          returnExceededTransferLimit: 'true',
          f: 'geojson',
        })
        const response = await fetch(`${BMA_QUERY_URL}?${params.toString()}`)
        if (!response.ok) throw new Error(`GIS service returned HTTP ${response.status}.`)
        const data = (await response.json()) as ArcGISResponse
        if (data.error) throw new Error(data.error.message || 'Overlay query failed.')
        if (requestId !== overlayReqRef.current) return
        const features = (data.features ?? []).filter((f) => {
          if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) {
            return false
          }
          const p = f.properties ?? {}
          return String(p.DES_NEW ?? '').trim() !== 'ถนน' && String(p.LP_DESCRIP ?? '').trim() !== 'ถนน'
        })
        setSource(map, 'zoning-overlay', { type: 'FeatureCollection', features })
        setOverlayStatus(data.exceededTransferLimit ? 'partial' : 'loaded')
        setOverlayMessage(
          data.exceededTransferLimit
            ? 'Partial draft zoning overlay: zoom in for more'
            : `${features.length.toLocaleString()} draft zoning polygons (reference only)`,
        )
      } catch (error) {
        if (requestId !== overlayReqRef.current) return
        setOverlayStatus('error')
        setOverlayMessage(error instanceof Error ? error.message : 'Zoning overlay unavailable')
      }
    }

    map.on('load', () => {
      const layers = map.getStyle().layers ?? []

      // Soft directional light so the 3D massing reads as solid volumes.
      map.setLight({ anchor: 'viewport', color: '#ffffff', intensity: 0.45, position: [1.6, 210, 55] })

      // --- satellite imagery, slotted under the basemap's labels ---
      map.addSource('satellite', {
        type: 'raster',
        tiles: [
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        ],
        tileSize: 256,
        maxzoom: 19,
        attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
      })
      const firstSymbol = layers.find((l) => l.type === 'symbol')?.id
      map.addLayer(
        { id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' } },
        firstSymbol,
      )

      // --- draft zoning overlay (kept faint; reference only) ---
      map.addSource('zoning-overlay', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'zoning-fill',
        type: 'fill',
        source: 'zoning-overlay',
        paint: {
          'fill-color': [
            'match',
            ['slice', ['get', 'DES_NEW'], 0, 1],
            'ย', '#e8a0a0',
            'พ', '#e6b45c',
            'อ', '#a5a5a5',
            'ก', '#91b98a',
            'ส', '#9b91c7',
            'ท', '#c18dba',
            '#c5c5c5',
          ],
          'fill-opacity': 0.1,
        },
      })
      map.addLayer({
        id: 'zoning-outline',
        type: 'line',
        source: 'zoning-overlay',
        paint: { 'line-color': '#ffffff', 'line-width': 0.7, 'line-opacity': 0.45 },
      })

      // --- real surrounding buildings, extruded from the basemap's own vector tiles ---
      // Colour ramps with height where OpenStreetMap has one; unmapped buildings default to 9.6 m.
      for (const l of layers) {
        if (l.type === 'fill-extrusion') map.setLayoutProperty(l.id, 'visibility', 'none')
      }
      const buildingLayer = layers
        .map((l) => l as unknown as { source?: string; 'source-layer'?: string })
        .find((l) => l['source-layer'] === 'building' && typeof l.source === 'string')
      if (buildingLayer?.source) {
        map.addLayer({
          id: 'context-3d',
          type: 'fill-extrusion',
          source: buildingLayer.source,
          'source-layer': 'building',
          minzoom: 14,
          paint: {
            'fill-extrusion-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], 9.6],
              0, '#e6e9ed',
              30, '#cfd5dd',
              80, '#aeb8c6',
              160, '#8794a9',
            ] as never,
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 9.6],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.94,
          },
        })
      }

      // --- allowed space: setbacks (2D) ---
      map.addSource('setbacks', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'setbacks-fill',
        type: 'fill',
        source: 'setbacks',
        filter: ['==', ['get', 'kind'], 'low'],
        paint: { 'fill-color': '#22c55e', 'fill-opacity': 0.22 },
      })
      map.addLayer({
        id: 'setbacks-low-line',
        type: 'line',
        source: 'setbacks',
        filter: ['==', ['get', 'kind'], 'low'],
        paint: { 'line-color': '#4ade80', 'line-width': 2.5 },
      })
      map.addLayer({
        id: 'setbacks-high-line',
        type: 'line',
        source: 'setbacks',
        filter: ['==', ['get', 'kind'], 'high'],
        paint: { 'line-color': '#fbbf24', 'line-width': 2.5, 'line-dasharray': [2, 2] },
      })

      // --- allowed volume + concept massing (3D) ---
      map.addSource('massing', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'massing-volume',
        type: 'fill-extrusion',
        source: 'massing',
        filter: ['==', ['get', 'kind'], 'volume'],
        paint: {
          'fill-extrusion-color': '#22c55e',
          'fill-extrusion-base': ['get', 'base'],
          'fill-extrusion-height': ['get', 'top'],
          'fill-extrusion-opacity': 0.24,
        },
      })
      map.addLayer({
        id: 'massing-concept',
        type: 'fill-extrusion',
        source: 'massing',
        filter: ['==', ['get', 'kind'], 'concept'],
        paint: {
          'fill-extrusion-color': ['get', 'color'],
          'fill-extrusion-base': ['get', 'base'],
          'fill-extrusion-height': ['get', 'top'],
          'fill-extrusion-opacity': 0.98,
        },
      })

      // --- plot, road edge, vertices ---
      map.addSource('plot', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'plot-fill',
        type: 'fill',
        source: 'plot',
        paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.12 },
      })
      map.addLayer({
        id: 'plot-outline',
        type: 'line',
        source: 'plot',
        paint: { 'line-color': '#ffffff', 'line-width': 3 },
      })
      map.addSource('road-edge', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'road-edge-highlight',
        type: 'line',
        source: 'road-edge',
        paint: { 'line-color': '#f59e0b', 'line-width': 6 },
      })
      map.addSource('plot-vertices', { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: 'plot-vertices',
        type: 'circle',
        source: 'plot-vertices',
        paint: {
          'circle-radius': 7,
          'circle-color': '#ffffff',
          'circle-stroke-color': '#16a34a',
          'circle-stroke-width': 3,
        },
      })

      void loadOverlay()
      setMapLoaded(true)
    })

    map.on('moveend', () => {
      window.clearTimeout(overlayTimer)
      overlayTimer = window.setTimeout(() => void loadOverlay(), 500)
    })

    // --- vertex dragging ---
    map.on('mouseenter', 'plot-vertices', () => {
      if (!drawingRef.current) map.getCanvas().style.cursor = 'grab'
    })
    map.on('mouseleave', 'plot-vertices', () => {
      if (dragRef.current === null) map.getCanvas().style.cursor = ''
    })
    map.on('mousedown', 'plot-vertices', (e) => {
      if (drawingRef.current) return
      const idx = Number(e.features?.[0]?.properties?.index)
      if (!Number.isInteger(idx)) return
      e.preventDefault()
      dragRef.current = idx
      movedRef.current = false
      map.dragPan.disable()
      map.getCanvas().style.cursor = 'grabbing'
    })
    map.on('mousemove', (e) => {
      const idx = dragRef.current
      if (idx === null) return
      const next = coordsRef.current.slice()
      next[idx] = [e.lngLat.lng, e.lngLat.lat]
      movedRef.current = true
      coordsRef.current = next
      setCoordinates(next)
    })
    map.on('mouseup', () => {
      if (dragRef.current === null) return
      dragRef.current = null
      map.dragPan.enable()
      map.getCanvas().style.cursor = ''
    })

    // --- click: add a corner while drawing, otherwise pick the road edge ---
    map.on('click', (e) => {
      if (drawingRef.current) {
        const next: Coord[] = [...coordsRef.current, [e.lngLat.lng, e.lngLat.lat]]
        coordsRef.current = next
        setCoordinates(next)
        return
      }
      if (movedRef.current) {
        movedRef.current = false
        return
      }
      const coords = coordsRef.current
      if (!completeRef.current || coords.length < 3) return
      const p = turf.point([e.lngLat.lng, e.lngLat.lat])
      let best = -1
      let bestD = Infinity
      coords.forEach((c, i) => {
        const d = turf.pointToLineDistance(
          p,
          turf.lineString([c, coords[(i + 1) % coords.length]]),
          { units: 'meters' },
        )
        if (d < bestD) {
          bestD = d
          best = i
        }
      })
      if (best >= 0 && bestD < 20) setRoadFacingEdge(best)
    })

    return () => {
      window.clearTimeout(overlayTimer)
      overlayReqRef.current++
      zoningReqRef.current++
      map.remove()
      mapRef.current = null
    }
  }, [])

  // ---------- first load: restore the saved plot, or place the sample plot ----------
  const placePreset = useCallback(
    (id: string, center?: Coord) => {
      const preset = PRESETS.find((p) => p.id === id)
      const map = mapRef.current
      if (!preset) return
      const c: Coord = center ?? (map ? [map.getCenter().lng, map.getCenter().lat] : SAMPLE_CENTER)
      const local = makeLocal(c)
      const next = preset.pts.map(([x, y]) => local.toLL(x, y))
      coordsRef.current = next
      setCoordinates(next)
      setIsDrawing(false)
      setPlotComplete(true)
      setRoadFacingEdge(null)
      fitTo(next)
    },
    [fitTo],
  )

  useEffect(() => {
    if (!mapLoaded || initRef.current) return
    initRef.current = true
    if (plotComplete && coordsRef.current.length >= 3) fitTo(coordsRef.current)
    else placePreset('sample', SAMPLE_CENTER)
  }, [mapLoaded, plotComplete, fitTo, placePreset])

  // ---------- derived geometry (cheap, immediate) ----------
  const validation = useMemo(
    () => (coordinates.length >= 3 ? validatePlotCoordinates(coordinates) : null),
    [coordinates],
  )
  const plotPoly: Feature<Polygon> | null =
    plotComplete && validation?.isValid ? validation.polygon : null
  const geometryError = validation && !validation.isValid ? validation.errors.join(' ') : null

  // ---------- heavy pipeline runs on deferred values so dragging stays smooth ----------
  const dPlot = useDeferredValue(plotPoly)
  const dCoords = useDeferredValue(coordinates)

  const siteAreaM2 = useMemo(() => (dPlot ? turf.area(dPlot) : 0), [dPlot])

  const effectiveEdge = useMemo(() => {
    if (!dPlot || dCoords.length < 3) return null
    if (roadFacingEdge !== null && roadFacingEdge < dCoords.length) return roadFacingEdge
    return longestEdge(dCoords)
  }, [dPlot, dCoords, roadFacingEdge])

  const frontageM = useMemo(
    () =>
      effectiveEdge === null || dCoords.length < 3
        ? null
        : turf.distance(dCoords[effectiveEdge], dCoords[(effectiveEdge + 1) % dCoords.length], {
            units: 'meters',
          }),
    [dCoords, effectiveEdge],
  )

  const frame = useMemo(
    () => (effectiveEdge === null ? null : makeRoadFrame(dCoords, effectiveEdge)),
    [dCoords, effectiveEdge],
  )

  // ---------- which rules apply: the 2013 plan (in force) or the BMA draft ----------
  const use2013 = ruleSet === 'law2013'
  const dominant = zoningResults[0] ?? null
  const rules2013 = useMemo(() => getRules2013(zone2013), [zone2013])
  const farRule = rules2013.find((r) => r.category === 'far') ?? null
  const osrRule = rules2013.find((r) => r.category === 'osr') ?? null
  const baseFar = use2013 ? (farRule?.value ?? null) : (dominant?.far ?? null)
  const baseOsr = use2013 ? (osrRule?.value ?? null) : (dominant?.osr ?? null)
  const far = farOverride ?? baseFar ?? FALLBACK_FAR
  const osr = osrOverride ?? baseOsr ?? FALLBACK_OSR
  const farBasis: Basis =
    farOverride !== null ? 'user' : baseFar !== null ? (use2013 ? 'verified' : 'draft-plan') : 'assumed'
  const osrBasis: Basis =
    osrOverride !== null ? 'user' : baseOsr !== null ? (use2013 ? 'verified' : 'draft-plan') : 'assumed'
  const zoneCode = use2013 ? zone2013 : (dominant?.code ?? '')
  const f2fM = floorHeightFor(buildingType)

  const envLow = useMemo(
    () =>
      dPlot
        ? calculateEnvelope(dPlot, dCoords, edgeSetbacks(dCoords.length, effectiveEdge, sideM, roadM))
        : null,
    [dPlot, dCoords, effectiveEdge, sideM, roadM],
  )
  const envHigh = useMemo(
    () =>
      dPlot
        ? calculateEnvelope(
            dPlot,
            dCoords,
            edgeSetbacks(dCoords.length, effectiveEdge, sideM, roadM, highSideM),
          )
        : null,
    [dPlot, dCoords, effectiveEdge, sideM, roadM, highSideM],
  )

  const volume = useMemo(
    () =>
      buildVolume({
        envLow: envLow?.polygon ?? null,
        envHigh: envHigh?.polygon ?? null,
        frame,
        roadWidthM,
        maxGfaM2: far * siteAreaM2,
        siteAreaM2,
        osrPct: osr,
        f2fM,
        highRiseM: HIGH_RISE_M,
      }),
    [envLow, envHigh, frame, roadWidthM, far, siteAreaM2, osr, f2fM],
  )

  const concepts = useMemo(
    () =>
      generateConcepts({
        siteAreaM2,
        envLow: envLow?.polygon ?? null,
        envHigh: envHigh?.polygon ?? null,
        frame,
        roadWidthM,
        far,
        farBasis,
        osrPct: osr,
        osrBasis,
        buildingType,
        zoneCode,
        highRiseM: HIGH_RISE_M,
      }),
    [siteAreaM2, envLow, envHigh, frame, roadWidthM, far, farBasis, osr, osrBasis, buildingType, zoneCode],
  )

  const selected = concepts.find((c) => c.id === selectedConceptId) ?? concepts[0] ?? null
  const passCount = concepts.filter((c) => c.status === 'pass').length

  // ---------- draft-plan lookup, debounced; re-runs whenever the plot changes ----------
  useEffect(() => {
    if (!plotPoly) return
    const timer = window.setTimeout(() => void lookupZoning(plotPoly), 600)
    return () => window.clearTimeout(timer)
  }, [plotPoly, lookupZoning])

  // ---------- push state into the map ----------
  useEffect(() => {
    if (!mapLoaded) return
    const map = mapRef.current
    if (validation?.isValid && validation.polygon) {
      setSource(map, 'plot', validation.polygon)
    } else if (coordinates.length >= 2) {
      const closed = coordinates.length >= 3 ? [...coordinates, coordinates[0]] : coordinates
      setSource(map, 'plot', turf.lineString(closed))
    } else {
      setSource(map, 'plot', EMPTY)
    }
    setSource(
      map,
      'plot-vertices',
      turf.featureCollection(coordinates.map((c, index) => turf.point(c, { index }))),
    )
  }, [mapLoaded, coordinates, validation])

  useEffect(() => {
    if (!mapLoaded) return
    const map = mapRef.current
    const n = dCoords.length
    if (!dPlot || effectiveEdge === null || n < 3) {
      setSource(map, 'road-edge', EMPTY)
      return
    }
    setSource(map, 'road-edge', turf.lineString([dCoords[effectiveEdge], dCoords[(effectiveEdge + 1) % n]]))
  }, [mapLoaded, dPlot, dCoords, effectiveEdge])

  useEffect(() => {
    if (!mapLoaded) return
    const map = mapRef.current
    const features: Feature[] = []
    if (envLow?.polygon) features.push(turf.feature(envLow.polygon.geometry, { kind: 'low' }))
    if (envHigh?.polygon) features.push(turf.feature(envHigh.polygon.geometry, { kind: 'high' }))
    setSource(map, 'setbacks', turf.featureCollection(features))
  }, [mapLoaded, envLow, envHigh])

  useEffect(() => {
    if (!mapLoaded) return
    const map = mapRef.current
    const features: Feature[] = []
    for (const t of volume.tiers) {
      features.push(turf.feature(t.polygon.geometry, { kind: 'volume', base: t.baseM, top: t.topM }))
    }
    if (selected) {
      const slab = Math.min(0.55, f2fM * 0.2)
      for (const p of selected.parts) {
        const glass = p.name === 'Tower' ? '#6f93ad' : p.name === 'Podium' ? '#9fb2c0' : '#8aaabf'
        const core = bufferM(p.polygon, -0.7) ?? p.polygon
        features.push(
          turf.feature(core.geometry, { kind: 'concept', base: p.baseM, top: p.topM, color: glass }),
        )
        for (let i = 0; i < p.floors; i++) {
          const base = p.baseM + i * f2fM
          const isRoof = i === p.floors - 1

          features.push(
            turf.feature(p.polygon.geometry, {
              kind: 'concept',
              base,
              top: base + (isRoof ? slab * 2.4 : slab),
              color: isRoof ? '#e9e6df' : '#f6f4ee',
            }),
          )
        }
      }
    }
    setSource(map, 'massing', turf.featureCollection(features))
  }, [mapLoaded, volume, selected, f2fM])

  useEffect(() => {
    const map = mapRef.current
    if (!mapLoaded || !map) return
    const set = (ids: string[], on: boolean) => {
      for (const id of ids) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
      }
    }
    set(['setbacks-fill', 'setbacks-low-line', 'setbacks-high-line'], showSetbacks)
    set(['massing-volume'], showVolume && viewMode === '3d')
    set(['massing-concept'], showConcept)
    if (map.getLayer('massing-concept')) {
      map.setPaintProperty('massing-concept', 'fill-extrusion-opacity', viewMode === '3d' ? 1 : 0.6)
    }
  }, [mapLoaded, showSetbacks, showVolume, showConcept, viewMode])

  useEffect(() => {
    const map = mapRef.current
    if (!mapLoaded || !map || !map.getLayer('satellite')) return
    map.setLayoutProperty('satellite', 'visibility', basemap === 'satellite' ? 'visible' : 'none')
  }, [mapLoaded, basemap])

  useEffect(() => {
    const map = mapRef.current
    if (!mapLoaded || !map) return
    if (appliedViewRef.current === null) {
      appliedViewRef.current = viewMode
      return
    }
    if (appliedViewRef.current === viewMode) return
    appliedViewRef.current = viewMode
    map.easeTo(
      viewMode === '3d'
        ? { pitch: 62, bearing: -25, duration: 900 }
        : { pitch: 0, bearing: 0, duration: 600 },
    )
  }, [mapLoaded, viewMode])

  // ---------- on-map dimension and callout labels ----------
  useEffect(() => {
    const map = mapRef.current
    if (!mapLoaded || !map) return
    const added: maplibregl.Marker[] = []
    const add = (at: [number, number], text: string, cls: string, offset: [number, number] = [0, 0]) => {
      const el = document.createElement('div')
      el.className = `map-label ${cls}`
      el.textContent = text
      added.push(new maplibregl.Marker({ element: el, offset }).setLngLat(at).addTo(map))
    }
    if (dPlot) {
      const n = dCoords.length
      dCoords.forEach((c, i) => {
        const d = dCoords[(i + 1) % n]
        const len = turf.distance(c, d, { units: 'meters' })
        add([(c[0] + d[0]) / 2, (c[1] + d[1]) / 2], `${len.toFixed(1)} m`, 'dim')
      })
    }
    if (showSetbacks && envLow?.polygon) {
      const p = turf.pointOnFeature(envLow.polygon).geometry.coordinates
      add([p[0], p[1]], 'BUILDABLE ENVELOPE', 'env')
    }
    if (showConcept && selected && viewMode === '3d') {
      const top = selected.parts[selected.parts.length - 1]
      const p = turf.pointOnFeature(top.polygon).geometry.coordinates
      add([p[0], p[1]], `${selected.heightM.toFixed(0)} m · ${selected.floors} floors`, 'height', [0, -30])
    }
    return () => {
      added.forEach((m) => m.remove())
    }
  }, [mapLoaded, dPlot, dCoords, envLow, selected, showSetbacks, showConcept, viewMode])

  // ---------- suggest a road width from the basemap's road class ----------
  useEffect(() => {
    const map = mapRef.current
    if (!mapLoaded || !map || !dPlot || effectiveEdge === null) return
    const timer = window.setTimeout(() => {
      try {
        const n = dCoords.length
        const a = dCoords[effectiveEdge]
        const b = dCoords[(effectiveEdge + 1) % n]
        const mid = map.project([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
        const box: [[number, number], [number, number]] = [
          [mid.x - 14, mid.y - 14],
          [mid.x + 14, mid.y + 14],
        ]
        for (const f of map.queryRenderedFeatures(box)) {
          const cls = f.properties?.class
          if (f.sourceLayer === 'transportation' && typeof cls === 'string' && ROAD_WIDTHS[cls]) {
            const name = String(f.properties?.name_en ?? f.properties?.name ?? 'Unnamed road')
            setRoadHint({ name, cls, widthM: ROAD_WIDTHS[cls] })
            return
          }
        }
        setRoadHint(null)
      } catch {
        setRoadHint(null)
      }
    }, 700)
    return () => window.clearTimeout(timer)
  }, [mapLoaded, dPlot, dCoords, effectiveEdge])

  // ---------- actions ----------
  const resetDerived = () => {
    zoningReqRef.current++
    setRoadFacingEdge(null)
    setZoningResults([])
    setZoningError(null)
    setZoningLoading(false)
    setRoadHint(null)
  }

  const startDrawing = () => {
    coordsRef.current = []
    setCoordinates([])
    setPlotComplete(false)
    resetDerived()
    setIsDrawing(true)
  }

  const undoPoint = () => {
    if (!isDrawing || coordsRef.current.length === 0) return
    const next = coordsRef.current.slice(0, -1)
    coordsRef.current = next
    setCoordinates(next)
  }

  const finishDrawing = () => {
    if (!validation?.isValid) return
    setIsDrawing(false)
    setPlotComplete(true)
    setRoadFacingEdge(null)
    fitTo(coordsRef.current)
  }

  const clearPlot = () => {
    coordsRef.current = []
    setCoordinates([])
    setIsDrawing(false)
    setPlotComplete(false)
    resetDerived()
  }

  const onEdgeChange = (e: ChangeEvent<HTMLSelectElement>) =>
    setRoadFacingEdge(e.target.value === '' ? null : Number(e.target.value))

  const numberSetter =
    (set: (v: number) => void, min: number) => (e: ChangeEvent<HTMLInputElement>) => {
      const v = Number(e.target.value)
      set(Number.isFinite(v) ? Math.max(min, v) : min)
    }

  const planSource = 'BMA Comprehensive Plan, 4th revision (draft), GIS layer'
  const lawNote =
    'Treated as the plan in force. Its original five-year period was extended; the extension notice is not yet cited here. FAR bonuses (up to +20%) are not applied.'
  const rules: {
    label: string
    value: string
    basis: Basis
    source?: string
    condition?: string
  }[] = [
    {
      label: 'FAR',
      value: `${far} : 1`,
      basis: farBasis,
      source: farBasis === 'verified' ? lawSource(farRule) : farBasis === 'draft-plan' ? planSource : undefined,
      condition: farBasis === 'verified' ? lawNote : undefined,
    },
    {
      label: 'Open space (OSR)',
      value: `${osr}% of floor area`,
      basis: osrBasis,
      source: osrBasis === 'verified' ? lawSource(osrRule) : osrBasis === 'draft-plan' ? planSource : undefined,
      condition:
        osrBasis === 'verified'
          ? 'Measured against total floor area. At least half of the open space must be planted ground.'
          : undefined,
    },
    { label: 'Road setback (< 23 m)', value: `${roadM} m`, basis: 'user', condition: 'Your input for the road edge of a building under 23 m.' },
    { label: 'Side / rear setback (< 23 m)', value: `${sideM} m`, basis: 'user' },
    {
      label: 'High-rise / extra-large separation',
      value: `${highSideM} m all round`,
      basis: 'verified',
      source: 'Ministerial Regulation No. 33 (B.E. 2535), Cl. 4, as amended',
      condition: `Applies only to buildings ${HIGH_RISE_M} m or more high, or extra-large (${EXTRA_LARGE_M2.toLocaleString('en-US')} m² or more in total or on one floor): the whole building, from other land and public roads, excluding foundations.`,
    },
    {
      label: 'Max height',
      value: `${HEIGHT_SLOPE} × (road + distance)`,
      basis: 'not-verified',
      condition: 'No applicable height limit is confirmed for this plot. Applied as a working assumption only.',
    },
    {
      label: 'Land use',
      value: `${BUILDING_TYPES.find((t) => t.id === buildingType)?.label ?? ''}${zoneCode ? ` · zone ${zoneCode}` : ''}`,
      basis: 'not-verified',
      condition:
        "Not verified for this plot. The zone code only gives the broad category; the zone's list of permitted uses has not been checked for this building type.",
    },
    ...(use2013 && dominant
      ? [
          {
            label: 'Draft plan at this plot (not law)',
            value: `${dominant.code} · FAR ${dominant.far ?? '–'} · OSR ${dominant.osr ?? '–'}%`,
            basis: 'draft-plan' as Basis,
            condition: 'Shown for comparison only. Draft zone codes do not match the 2013 codes.',
          },
        ]
      : []),
  ]

  const maxGfa = far * siteAreaM2

  const limitText =
    volume.limitedBy === 'far'
      ? 'Limited by FAR'
      : volume.limitedBy === 'osr'
        ? 'Limited by open space'
        : volume.limitedBy === 'height'
          ? 'Stopped by modelled height constraint'
          : 'Model iteration cap reached'

  const volumeLimitDescription =
    volume.limitedBy === 'far'
      ? 'The generated stack reached the floor-area allowance calculated from FAR.'
      : volume.limitedBy === 'osr'
        ? 'The generated stack reached the floor-area allowance calculated from the open-space ratio.'
        : volume.limitedBy === 'height'
          ? 'The generated stack could not continue under the modelled road-distance height assumption and available envelope.'
          : 'The generated stack reached the calculation iteration cap. This is not a planning limit.'

  const buildingLabel = BUILDING_TYPES.find((t) => t.id === buildingType)?.label ?? ''

  return (
    <main className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo">
            <Icon name="building" size={20} />
          </div>
          <div>
            <b>Bangkok Buildable</b>
            <span>What can I build on this plot?</span>
          </div>
        </div>
        <div className="crumbs">
          <Icon name="pin" size={16} />
          Bangkok <i>/</i> {zoneCode ? `Zone ${zoneCode}` : 'Plot'}
        </div>
        <div className="live">
          <span className="dot" />
          LIVE MODEL
        </div>
      </header>

      <div className="layout">
        {/* ---------------- LEFT: site and rules ---------------- */}
        <aside className="panel">
          <section className="card">
            <h3>
              <Icon name="pin" size={16} /> Site &amp; rules
            </h3>

            <button className="btn btn-primary" onClick={startDrawing} disabled={isDrawing}>
              {isDrawing ? 'Click the map to add corners…' : '＋ Draw plot boundary'}
            </button>
            <div className="btn-row">
              <button className="btn" onClick={finishDrawing} disabled={!isDrawing || !validation?.isValid}>
                Finish
              </button>
              <button className="btn btn-ghost" onClick={undoPoint} disabled={!isDrawing || coordinates.length === 0}>
                Undo
              </button>
              <button className="btn btn-ghost" onClick={clearPlot} disabled={coordinates.length === 0}>
                Clear
              </button>
            </div>
            <select
              className="field-input"
              value=""
              onChange={(e) => {
                if (e.target.value) placePreset(e.target.value)
              }}
            >
              <option value="">Load example plot…</option>
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            {geometryError && <div className="note note-error">{geometryError}</div>}

            <div className="kv">
              <Icon name="pin" />
              <span>Zone</span>
              <b>{use2013 ? zone2013 : dominant ? dominant.code : zoningLoading ? 'Looking up…' : '—'}</b>
            </div>
            <div className="kv">
              <Icon name="ruler" />
              <span>Plot area</span>
              <b>{validation?.isValid ? `${fmt0(validation.areaM2 ?? 0)} m²` : '—'}</b>
            </div>
            <div className="kv">
              <Icon name="road" />
              <span>Road frontage</span>
              <b>{frontageM !== null ? `${frontageM.toFixed(1)} m` : '—'}</b>
            </div>
            <div className="kv kv-select">
              <Icon name="building" />
              <span>Building type</span>
            </div>
            <select
              className="field-input"
              value={buildingType}
              onChange={(e) => {
                if (isBuildingType(e.target.value)) setBuildingType(e.target.value)
              }}
            >
              {BUILDING_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>

            <div className="kv kv-select">
              <Icon name="scale" />
              <span>Rules to apply</span>
            </div>
            <select
              className="field-input"
              value={ruleSet}
              onChange={(e) => setRuleSet(e.target.value === 'draft' ? 'draft' : 'law2013')}
            >
              <option value="law2013">2013 plan (in force)</option>
              <option value="draft">Draft 4th revision (BMA lookup)</option>
            </select>
            {use2013 && (
              <>
                <label className="field-label">Zone (2013 plan, brown zones)</label>
                <select
                  className="field-input"
                  value={zone2013}
                  onChange={(e) => {
                    const v = e.target.value as BrownZoneCode
                    if (BROWN_ZONES.includes(v)) setZone2013(v)
                  }}
                >
                  {BROWN_ZONES.map((z) => (
                    <option key={z} value={z}>
                      {zoneLabel(z)}
                    </option>
                  ))}
                </select>
                <div className="note">
                  The live BMA map for the 2013 plan needs an account, so you choose the zone. Check it
                  on the official zoning map before relying on a result.
                </div>
              </>
            )}

            {plotPoly && (
              <>
                <div className="kv kv-select">
                  <Icon name="road" />
                  <span>Road it faces</span>
                </div>
                <select className="field-input" value={roadFacingEdge ?? ''} onChange={onEdgeChange}>
                  <option value="">Auto: longest edge (provisional)</option>
                  {coordinates.map((c, i) => (
                    <option key={i} value={i}>
                      Edge {i + 1} ·{' '}
                      {turf.distance(c, coordinates[(i + 1) % coordinates.length], { units: 'meters' }).toFixed(1)} m
                    </option>
                  ))}
                </select>
                {roadFacingEdge === null && (
                  <div className="note">Click an edge on the map to set the road it faces.</div>
                )}
                <label className="field-label">Road width (m)</label>
                <input
                  className="field-input"
                  type="number"
                  min={3}
                  step={0.5}
                  value={roadWidthM}
                  onChange={numberSetter(setRoadWidthM, 3)}
                />
                {roadHint && (
                  <button className="link-btn" onClick={() => setRoadWidthM(roadHint.widthM)}>
                    Map shows “{roadHint.name}” ({roadHint.cls}): use ~{roadHint.widthM} m
                  </button>
                )}
              </>
            )}
          </section>

          <section className="card">
            <h3>
              <Icon name="scale" size={16} /> Regulatory constraints
            </h3>
            <div className="rules">
              {rules.map((r) => (
                <div className="rule" key={r.label}>
                  <span>{r.label}</span>
                  <b>{r.value}</b>
                  <em className={`badge badge-${r.basis}`}>{BASIS_LABEL[r.basis]}</em>
                  {r.source && <small>Source: {r.source}</small>}
                  {r.condition && <small>{r.condition}</small>}
                </div>
              ))}
            </div>
            {zoningError && (
              <div className="note">
                {zoningError}
                {!use2013 ? ' FAR and OSR use the values in the assumptions panel.' : ''}
              </div>
            )}
            {dominant?.requirementsLink && (
              <a className="link-btn" href={dominant.requirementsLink} target="_blank" rel="noreferrer">
                Open the draft-plan zone requirements document ↗
              </a>
            )}
            <details className="tune">
              <summary>Adjust assumptions</summary>
              <label className="field-label">Setback, sides and rear (m)</label>
              <input className="field-input" type="number" min={0} step={0.5} value={sideM} onChange={numberSetter(setSideM, 0)} />
              <label className="field-label">Setback, road edge (m)</label>
              <input className="field-input" type="number" min={0} step={0.5} value={roadM} onChange={numberSetter(setRoadM, 0)} />
              <label className="field-label">High-rise / extra-large separation (m, minimum {HIGH_RISE_SEPARATION_M})</label>
              <input className="field-input" type="number" min={0} step={0.5} value={highSideM} onChange={numberSetter(setHighSideM, HIGH_RISE_SEPARATION_M)} />
              <label className="field-label">FAR (blank = rule set value)</label>
              <input
                className="field-input"
                type="number"
                min={0}
                step={0.5}
                value={farOverride ?? ''}
                placeholder={String(baseFar ?? FALLBACK_FAR)}
                onChange={(e) => setFarOverride(e.target.value === '' ? null : Math.max(0, Number(e.target.value)))}
              />
              <label className="field-label">OSR % (blank = rule set value)</label>
              <input
                className="field-input"
                type="number"
                min={0}
                step={0.5}
                value={osrOverride ?? ''}
                placeholder={String(baseOsr ?? FALLBACK_OSR)}
                onChange={(e) => setOsrOverride(e.target.value === '' ? null : Math.max(0, Number(e.target.value)))}
              />
            </details>
            <div className="info-box">
              <Icon name="info" size={16} />
              <span>
                {use2013
                  ? 'FAR and open space come from the 2013 Bangkok plan. Rules badged “Not verified” or “Assumed” are working assumptions, not confirmed law.'
                  : 'Zone data is from the BMA draft fourth-revision plan, which is not yet law. Rules badged “Not verified” or “Assumed” are working assumptions, not confirmed law.'}
              </span>
            </div>
          </section>
        </aside>

        {/* ---------------- CENTRE: the 3D site ---------------- */}
        <section className="stage">
          <div className="map" ref={mapContainer} />

          <div className="chips">
            <label className="chip">
              <input type="checkbox" checked={showSetbacks} onChange={(e) => setShowSetbacks(e.target.checked)} />
              <i className="sw sw-low" /> Setbacks
            </label>
            <label className="chip">
              <input type="checkbox" checked={showVolume} onChange={(e) => setShowVolume(e.target.checked)} />
              <i className="sw sw-vol" /> Allowed volume
            </label>
            <label className="chip">
              <input type="checkbox" checked={showConcept} onChange={(e) => setShowConcept(e.target.checked)} />
              <i className="sw sw-concept" /> Selected design
            </label>
          </div>

          <div className="status">
            <span className={`overlay-status-dot ${overlayStatus}`} />
            {isDrawing ? `Drawing · ${coordinates.length} points` : overlayMessage}
          </div>

          <div className="toolbar">
            <div className="seg">
              <button className={`tbtn ${viewMode === '3d' ? 'active' : ''}`} onClick={() => setViewMode('3d')}>
                <Icon name="cube" size={16} /> 3D
              </button>
              <button className={`tbtn ${viewMode === '2d' ? 'active' : ''}`} onClick={() => setViewMode('2d')}>
                <Icon name="layers" size={16} /> Plan
              </button>
            </div>
            <div className="seg">
              <button className={`tbtn ${basemap === 'satellite' ? 'active' : ''}`} onClick={() => setBasemap('satellite')}>
                Satellite
              </button>
              <button className={`tbtn ${basemap === 'map' ? 'active' : ''}`} onClick={() => setBasemap('map')}>
                Map
              </button>
            </div>
            <button
              className={`tbtn solo ${showCompare ? 'active' : ''}`}
              onClick={() => setShowCompare((v) => !v)}
              disabled={concepts.length === 0}
            >
              <Icon name="columns" size={16} /> Compare
            </button>
          </div>

          {showCompare && concepts.length > 0 && (
            <div className="compare">
              <div className="compare-head">
                <b>Compare options</b>
                <button className="btn btn-ghost" onClick={() => setShowCompare(false)}>
                  Close
                </button>
              </div>
              <table>
                <thead>
                  <tr>
                    <th />
                    {concepts.map((c) => (
                      <th key={c.id}>{c.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ['Result', (c: Concept) => (c.status === 'pass' ? 'MODEL FIT' : 'MODEL BREACH')],
                      ['Floors', (c: Concept) => String(c.floors)],
                      ['Height', (c: Concept) => `${c.heightM.toFixed(1)} m`],
                      ['Gross floor area', (c: Concept) => `${fmt0(c.gfaM2)} m²`],
                      ['FAR used', (c: Concept) => `${c.farActual.toFixed(2)} / ${far}`],
                      ['Ground coverage', (c: Concept) => `${c.coveragePct.toFixed(0)}%`],
                      ['Open space', (c: Concept) => `${fmt0(c.openSpaceM2)} m²`],
                      ['Net saleable', (c: Concept) => `${fmt0(c.netAreaM2)} m²`],
                    ] as [string, (c: Concept) => string][]
                  ).map(([label, fn]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      {concepts.map((c) => (
                        <td key={c.id}>{fn(c)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ---------------- RIGHT: concept options ---------------- */}
        <aside className="panel">
          <section className="card">
            <h3>
              <Icon name="cube" size={16} /> Concept options
              <span className="count">
                {passCount} of {concepts.length} fit modelled checks
              </span>
            </h3>

            {!plotPoly && (
              <div className="empty">Draw a plot, or load an example plot, to see what fits.</div>
            )}
            {plotPoly && concepts.length === 0 && (
              <div className="empty">
                No {buildingLabel.toLowerCase()} design fits. The setbacks, height rule or open-space
                rule leave too little room. Reduce the setbacks, widen the road, or pick another type.
              </div>
            )}

            {plotPoly && concepts.length === 1 && (
              <div className="note">
                Only one design type fits this plot. The tower option needs room inside the {highSideM} m
                high-rise separation (about {fmt0(envHigh?.areaM2 ?? 0)} m² is left here), enough road
                width for the height rule, and enough FAR headroom.
              </div>
            )}

            {concepts.length > 0 && (
              <div className="note">
                Model fit means the concept has no failed checks among the constraints currently
                modelled. It is not legal approval. Some planning inputs and regulatory requirements
                remain assumed or unverified and require professional review.
              </div>
            )}

            {concepts.map((c, i) => {
              const isSel = selected?.id === c.id
              const rows: { label: string; value: string; id: string }[] = [
                { label: 'FAR', value: `${c.farActual.toFixed(2)} / ${far}`, id: 'far' },
                { label: 'Setbacks', value: checkStatus(c, 'setbacks') === 'pass' ? 'OK' : 'Breach', id: 'setbacks' },
                {
                  label: 'Open space',
                  value: `${siteAreaM2 > 0 ? ((c.openSpaceM2 / siteAreaM2) * 100).toFixed(0) : 0}% of plot`,
                  id: 'osr',
                },
                { label: 'Height', value: `${c.heightM.toFixed(1)} m`, id: 'height' },
              ]
              return (
                <article
                  key={c.id}
                  className={`concept ${isSel ? 'selected' : ''}`}
                  onClick={() => setSelectedConceptId(c.id)}
                >
                  <div className="concept-head">
                    <div>
                      <small>Option {String.fromCharCode(65 + i)}</small>
                      <b>{c.name}</b>
                    </div>
                    <span className={`pill ${c.status}`}>
                      <Icon name={c.status === 'pass' ? 'check' : 'cross'} size={13} />
                      {c.status === 'pass' ? 'MODEL FIT' : 'MODEL BREACH'}
                    </span>
                  </div>
                  <div className="thumb-wrap">
                    <ConceptThumb concept={c} plot={dPlot} env={envLow?.polygon ?? null} />
                  </div>
                  <p className="concept-desc">{c.description}</p>
                  <div className="headline">
                    {rows.map((r) => (
                      <div className="hl-row" key={r.id}>
                        <Tick status={checkStatus(c, r.id)} />
                        <span>{r.label}</span>
                        <b>{r.value}</b>
                      </div>
                    ))}
                  </div>
                  <div className="mini-stats">
                    <div><small>Floors</small><b>{c.floors}</b></div>
                    <div><small>GFA</small><b>{fmt0(c.gfaM2)} m²</b></div>
                    <div><small>Net</small><b>{fmt0(c.netAreaM2)} m²</b></div>
                  </div>
                  <details className="full" onClick={(e) => e.stopPropagation()}>
                    <summary>Full checklist</summary>
                    {c.checks.map((ch) => (
                      <div className="check-row" key={ch.id} title={ch.detail}>
                        <Tick status={ch.status} />
                        <div>
                          <b>{ch.name}</b>
                          <span>
                            {ch.value} · {ch.limit}
                          </span>
                        </div>
                        <em className={`badge badge-${ch.basis}`}>{BASIS_LABEL[ch.basis]}</em>
                      </div>
                    ))}
                  </details>
                </article>
              )
            })}
          </section>

          {plotPoly && (
            <section className="card">
              <h3>
                <Icon name="layers" size={16} /> Allowed space
                <span className="count">{limitText}</span>
              </h3>
              <div className="stats">
                <div><small>Plot</small><b>{fmt0(siteAreaM2)} m²</b></div>
                <div><small>Buildable (&lt; 23 m)</small><b>{fmt0(envLow?.areaM2 ?? 0)} m²</b></div>
                <div><small>Buildable (high-rise)</small><b>{fmt0(envHigh?.areaM2 ?? 0)} m²</b></div>
                <div><small>Max GFA (FAR)</small><b>{fmt0(maxGfa)} m²</b></div>
                <div>
                  <small>Generated massing height</small>
                  <b>{volume.maxHeightM.toFixed(1)} m</b>
                </div>
                <div><small>GFA of volume</small><b>{fmt0(volume.gfaM2)} m²</b></div>
              </div>
              <p className="fine">{volumeLimitDescription}</p>
              <p className="fine">
                This is the height of the generated massing stack, not a confirmed statutory maximum
                building height. The road-distance height formula is an unverified working assumption.
              </p>
              {envLow && envLow.status !== 'calculated' && (
                <div className="note note-error">{envLow.warnings.join(' ')}</div>
              )}
              <p className="fine">
                Concept massing only. Parking, fire access, structure and bonuses are not modelled.
                Surrounding buildings use OpenStreetMap heights where they are mapped and a 9.6 m
                default elsewhere, so many Bangkok blocks look the same height. Their colour darkens
                with height.
              </p>
            </section>
          )}
        </aside>
      </div>
    </main>
  )
}

export default App
