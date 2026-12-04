
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import * as turf from '@turf/turf'
import type { Feature, FeatureCollection, Polygon, MultiPolygon } from 'geojson'
import { toZoningRecords } from './engine/zoning'
import { calculateFeasibility } from './engine/feasibility'
import { validatePlotCoordinates } from './engine/geometry'
import { calculateBuildableEnvelope } from './engine/envelope'
import { generateConcepts } from './engine/concepts'
import 'maplibre-gl/dist/maplibre-gl.css'
import './App.css'

maplibregl.setWorkerUrl(workerUrl)

type Coordinate = [number, number]
type PolygonFeature = Feature<Polygon | MultiPolygon>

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

const BMA_LAYER_URL =
  'https://cpudgiapp.bangkok.go.th/arcgis/rest/services/Plan4BKK/Comprehensiveplan4_15day/MapServer/1'

const BMA_QUERY_URL = `${BMA_LAYER_URL}/query`

const EMPTY_FEATURE_COLLECTION: FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
}

function App() {
  const mapContainer = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const coordinatesRef = useRef<Coordinate[]>([])
  const drawingRef = useRef(false)
  const zoningRequestRef = useRef(0)
  const overlayRequestRef = useRef(0)

  const [isDrawing, setIsDrawing] = useState(false)
  const [coordinates, setCoordinates] = useState<Coordinate[]>([])
  const [plotArea, setPlotArea] = useState<number | null>(null)
  const [perimeter, setPerimeter] = useState<number | null>(null)
  const [plotComplete, setPlotComplete] = useState(false)
  const [geometryError, setGeometryError] = useState<string | null>(null)

  const [developmentType, setDevelopmentType] = useState(
    'Condominium / Residential',
  )
  const [selectedConceptId, setSelectedConceptId] = useState(
  'courtyard-block',
  )

  const [roadFacingEdge, setRoadFacingEdge] = useState<number | null>(null)
  const [siteCenter, setSiteCenter] = useState<Coordinate | null>(null)
  const [uniformSetbackM, setUniformSetbackM] = useState(3)
  const [roadSetbackM, setRoadSetbackM] = useState(6)

  const [zoningLoading, setZoningLoading] = useState(false)
  const [zoningError, setZoningError] = useState<string | null>(null)
  const [zoningResults, setZoningResults] = useState<ZoningResult[]>([])
  const [partialGisResult, setPartialGisResult] = useState(false)

  const [overlayStatus, setOverlayStatus] =
    useState<OverlayStatus>('loading')
  const [overlayMessage, setOverlayMessage] =
    useState('Loading draft zoning layer…')

  // --------------------------------------------------
  // DRAFT GEOMETRY UPDATE
  // --------------------------------------------------

  const updateDraftGeometry = (nextCoordinates: Coordinate[]) => {
    coordinatesRef.current = nextCoordinates
    setCoordinates(nextCoordinates)

    const source = mapRef.current?.getSource('plot') as
      | maplibregl.GeoJSONSource
      | undefined

    if (nextCoordinates.length < 3) {
      source?.setData(EMPTY_FEATURE_COLLECTION)
      setPlotArea(null)
      setPerimeter(null)
      setGeometryError(null)
      return
    }

    const validation = validatePlotCoordinates(nextCoordinates)

    if (validation.isValid && validation.polygon) {
      source?.setData(validation.polygon)
      setPlotArea(validation.areaM2)
      setPerimeter(validation.perimeterM)
      setGeometryError(null)
    } else {
      source?.setData(EMPTY_FEATURE_COLLECTION)
      setPlotArea(null)
      setPerimeter(null)
      setGeometryError(
        validation.errors.join(' ') || 'The plot boundary is invalid.',
      )
    }
  }

  // --------------------------------------------------
  // VISIBLE-MAP ZONING OVERLAY
  // --------------------------------------------------

  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const loadVisibleZoning = async () => {
      if (!map.isStyleLoaded() || !map.getSource('zoning-overlay')) return

      const requestId = ++overlayRequestRef.current

      setOverlayStatus('loading')
      setOverlayMessage('Loading zoning polygons for this map area…')

      try {
        const bounds = map.getBounds()

        const params = new URLSearchParams({
          where: '1=1',
          geometry: JSON.stringify({
            xmin: bounds.getWest(),
            ymin: bounds.getSouth(),
            xmax: bounds.getEast(),
            ymax: bounds.getNorth(),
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

        if (!response.ok) {
          throw new Error(`GIS service returned HTTP ${response.status}.`)
        }

        const data = (await response.json()) as ArcGISResponse

        if (data.error) {
          throw new Error(data.error.message || 'The zoning overlay query failed.')
        }

        if (requestId !== overlayRequestRef.current) return

        const features = (data.features ?? []).filter((feature) => {
          if (
            !feature.geometry ||
            (feature.geometry.type !== 'Polygon' &&
              feature.geometry.type !== 'MultiPolygon')
          ) {
            return false
          }

          const properties = feature.properties ?? {}
          const code = String(properties.DES_NEW ?? '').trim()
          const description = String(properties.LP_DESCRIP ?? '').trim()

          return code !== 'ถนน' && description !== 'ถนน'
        })

        const source = map.getSource('zoning-overlay') as
          | maplibregl.GeoJSONSource
          | undefined

        source?.setData({
          type: 'FeatureCollection',
          features,
        })

        if (data.exceededTransferLimit) {
          setOverlayStatus('partial')
          setOverlayMessage(
            'Partial overlay: zoom in to load more zoning polygons.',
          )
        } else {
          setOverlayStatus('loaded')
          setOverlayMessage(
            `${features.length.toLocaleString()} draft zoning features loaded`,
          )
        }
      } catch (error) {
        if (requestId !== overlayRequestRef.current) return

        console.error('Zoning overlay failed:', error)

        setOverlayStatus('error')
        setOverlayMessage(
          error instanceof Error
            ? error.message
            : 'Could not load the zoning overlay.',
        )
      }
    }

    if (map.isStyleLoaded() && map.getSource('zoning-overlay')) {
      void loadVisibleZoning()
    }

    map.on('moveend', loadVisibleZoning)

    return () => {
      map.off('moveend', loadVisibleZoning)
      overlayRequestRef.current++
    }
  }, [plotComplete])

  // --------------------------------------------------
  // MAP INITIALIZATION
  // --------------------------------------------------

  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return

    const map = new maplibregl.Map({
      container: mapContainer.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [100.5018, 13.7563],
      zoom: 12,
      pitch: 0,
    })

    mapRef.current = map

    map.addControl(new maplibregl.NavigationControl(), 'top-right')
    map.doubleClickZoom.disable()

    map.on('load', () => {
      map.addSource('zoning-overlay', {
        type: 'geojson',
        data: EMPTY_FEATURE_COLLECTION,
      })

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
          'fill-opacity': 0.30,
        },
      })

      map.addLayer({
        id: 'zoning-outline',
        type: 'line',
        source: 'zoning-overlay',
        paint: {
          'line-color': '#777777',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            10, 0.35,
            15, 1,
            18, 1.5,
          ],
          'line-opacity': 0.75,
        },
      })

      map.addLayer({
        id: 'zoning-labels',
        type: 'symbol',
        source: 'zoning-overlay',
        minzoom: 13,
        layout: {
          'text-field': ['coalesce', ['get', 'LUP_CODE'], ['get', 'DES_NEW']],
          'text-font': ['Open Sans Regular'],
          'text-size': [
            'interpolate',
            ['linear'],
            ['zoom'],
            13, 9,
            17, 12,
          ],
          'text-allow-overlap': false,
          'text-ignore-placement': false,
        },
        paint: {
          'text-color': '#303030',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      })

      map.addSource('plot', {
        type: 'geojson',
        data: EMPTY_FEATURE_COLLECTION,
      })

      map.addLayer({
        id: 'plot-fill',
        type: 'fill',
        source: 'plot',
        paint: {
          'fill-color': '#a78bfa',
          'fill-opacity': 0.22,
        },
      })

      map.addLayer({
        id: 'plot-outline',
        type: 'line',
        source: 'plot',
        paint: {
          'line-color': '#8b5cf6',
          'line-width': 3,
        },
      })

      map.addLayer({
        id: 'plot-points',
        type: 'circle',
        source: 'plot',
        paint: {
          'circle-radius': 6,
          'circle-color': '#ffffff',
          'circle-stroke-color': '#8b5cf6',
          'circle-stroke-width': 3,
        },
      })

      map.addSource('road-edge', {
        type: 'geojson',
        data: EMPTY_FEATURE_COLLECTION,
      })

      map.addLayer({
        id: 'road-edge-highlight',
        type: 'line',
        source: 'road-edge',
        paint: {
          'line-color': '#f59e0b',
          'line-width': 6,
        },
      })

      // --------------------------------------------------
      // BUILDABLE ENVELOPE MAP LAYER
      // --------------------------------------------------

      map.addSource('buildable-envelope', {
        type: 'geojson',
        data: EMPTY_FEATURE_COLLECTION,
      })

      map.addLayer({
        id: 'buildable-envelope-fill',
        type: 'fill',
        source: 'buildable-envelope',
        paint: {
          'fill-color': '#22c55e',
          'fill-opacity': 0.30,
        },
      })

      map.addLayer({
        id: 'buildable-envelope-outline',
        type: 'line',
        source: 'buildable-envelope',
        paint: {
          'line-color': '#15803d',
          'line-width': 3,
        },
      })

      void loadInitialOverlay(map)
    })

    map.on('click', (event) => {
      if (!drawingRef.current) return

      const point: Coordinate = [event.lngLat.lng, event.lngLat.lat]

      const updated = [...coordinatesRef.current, point]

      updateDraftGeometry(updated)
    })

    return () => {
      overlayRequestRef.current++
      zoningRequestRef.current++
      map.remove()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    drawingRef.current = isDrawing
  }, [isDrawing])

  // --------------------------------------------------
  // INITIAL OVERLAY REQUEST
  // --------------------------------------------------

  const loadInitialOverlay = async (map: maplibregl.Map) => {
    const requestId = ++overlayRequestRef.current

    setOverlayStatus('loading')
    setOverlayMessage('Loading draft zoning layer…')

    try {
      const bounds = map.getBounds()

      const params = new URLSearchParams({
        where: '1=1',
        geometry: JSON.stringify({
          xmin: bounds.getWest(),
          ymin: bounds.getSouth(),
          xmax: bounds.getEast(),
          ymax: bounds.getNorth(),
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

      if (!response.ok) {
        throw new Error(`GIS service returned HTTP ${response.status}.`)
      }

      const data = (await response.json()) as ArcGISResponse

      if (data.error) {
        throw new Error(data.error.message || 'The zoning overlay query failed.')
      }

      if (requestId !== overlayRequestRef.current) return

      const features = (data.features ?? []).filter((feature) => {
        if (
          !feature.geometry ||
          (feature.geometry.type !== 'Polygon' &&
            feature.geometry.type !== 'MultiPolygon')
        ) {
          return false
        }

        const properties = feature.properties ?? {}
        const code = String(properties.DES_NEW ?? '').trim()
        const description = String(properties.LP_DESCRIP ?? '').trim()

        return code !== 'ถนน' && description !== 'ถนน'
      })

      const source = map.getSource('zoning-overlay') as
        | maplibregl.GeoJSONSource
        | undefined

      source?.setData({
        type: 'FeatureCollection',
        features,
      })

      if (data.exceededTransferLimit) {
        setOverlayStatus('partial')
        setOverlayMessage(
          'Partial overlay: zoom in to load more zoning polygons.',
        )
      } else {
        setOverlayStatus('loaded')
        setOverlayMessage(
          `${features.length.toLocaleString()} draft zoning features loaded`,
        )
      }
    } catch (error) {
      if (requestId !== overlayRequestRef.current) return

      console.error('Initial zoning overlay failed:', error)

      setOverlayStatus('error')
      setOverlayMessage(
        error instanceof Error
          ? error.message
          : 'Could not load the zoning overlay.',
      )
    }
  }

  // --------------------------------------------------
  // ZONING LOOKUP FOR SELECTED PLOT
  // --------------------------------------------------

  const lookupZoning = async (polygon: Feature<Polygon>) => {
    const requestId = ++zoningRequestRef.current

    setZoningLoading(true)
    setZoningError(null)
    setZoningResults([])
    setPartialGisResult(false)

    try {
      const normalizedPolygon = turf.rewind(
        polygon,
        { reverse: false },
      ) as Feature<Polygon>

      const params = new URLSearchParams({
        where: '1=1',
        geometry: JSON.stringify({
          rings: normalizedPolygon.geometry.coordinates,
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

      if (!response.ok) {
        throw new Error(`GIS service returned HTTP ${response.status}.`)
      }

      const data = (await response.json()) as ArcGISResponse

      if (data.error) {
        throw new Error(data.error.message || 'The GIS query failed.')
      }

      if (requestId !== zoningRequestRef.current) return

      const features = data.features ?? []

      if (features.length === 0) {
        setZoningResults([])
        setZoningError(
          'No zoning polygons were returned for this plot. The site may be outside the available draft-plan coverage.',
        )
        return
      }

      const plotAreaValue = turf.area(polygon)

      if (!Number.isFinite(plotAreaValue) || plotAreaValue <= 0) {
        throw new Error('The selected plot has an invalid area.')
      }

      const groupedZones = new Map<string, ZoningResult>()

      for (const feature of features) {
        if (
          !feature.geometry ||
          (feature.geometry.type !== 'Polygon' &&
            feature.geometry.type !== 'MultiPolygon')
        ) {
          continue
        }

        const properties = (feature.properties ?? {}) as Record<string, unknown>

        const code = String(properties.DES_NEW ?? '')
        const description = String(
          properties.LP_DESCRIP ?? 'Unclassified area',
        )

        if (code.trim() === 'ถนน' || description.trim() === 'ถนน') {
          continue
        }

        const zoneFeature = feature as PolygonFeature

        let intersection: Feature<Polygon | MultiPolygon> | null = null

        try {
          intersection = turf.intersect(
            turf.featureCollection([
              polygon as PolygonFeature,
              zoneFeature,
            ]),
          )
        } catch (error) {
          console.warn('Could not intersect a zoning feature:', error)
          continue
        }

        if (!intersection) continue

        const intersectionArea = turf.area(intersection)

        if (!Number.isFinite(intersectionArea) || intersectionArea <= 0) {
          continue
        }

        const farValue = properties.FAR
        const osrValue = properties.OSR

        const far =
          farValue !== null && farValue !== undefined && farValue !== ''
            ? Number(farValue)
            : null

        const osr =
          osrValue !== null && osrValue !== undefined && osrValue !== ''
            ? Number(osrValue)
            : null

        const validFar =
          far !== null && Number.isFinite(far) ? far : null

        const validOsr =
          osr !== null && Number.isFinite(osr) ? osr : null

        const zoneNumber = String(properties.LUP_CODE ?? 'Not provided')
        const key = `${code}-${zoneNumber}`
        const existing = groupedZones.get(key)

        if (existing) {
          existing.area += intersectionArea
          existing.share = (existing.area / plotAreaValue) * 100

          if (existing.far !== validFar) existing.far = null
          if (existing.osr !== validOsr) existing.osr = null
        } else {
          groupedZones.set(key, {
            code: code || 'Not provided',
            areaCode: zoneNumber,
            description,
            area: intersectionArea,
            share: (intersectionArea / plotAreaValue) * 100,
            far: validFar,
            osr: validOsr,
            requirementsLink: properties.LINK
              ? String(properties.LINK)
              : null,
          })
        }
      }

      const sortedZones = Array.from(groupedZones.values()).sort(
        (a, b) => b.area - a.area,
      )

      if (requestId !== zoningRequestRef.current) return

      setZoningResults(sortedZones)

      if (data.exceededTransferLimit) {
        setPartialGisResult(true)
        setZoningError(
          'The GIS service limited the number of returned features. Zoning coverage may be incomplete.',
        )
      } else if (sortedZones.length === 0) {
        setZoningError(
          'The service returned features, but no intersecting land-use polygons could be calculated.',
        )
      }
    } catch (error) {
      if (requestId !== zoningRequestRef.current) return

      console.error('Zoning lookup failed:', error)

      setZoningError(
        error instanceof Error
          ? error.message.includes('Failed to fetch')
            ? 'The browser could not connect to the BMA GIS service. This may be a cross-origin (CORS) restriction.'
            : error.message
          : 'An unexpected error occurred during the zoning lookup.',
      )
    } finally {
      if (requestId === zoningRequestRef.current) {
        setZoningLoading(false)
      }
    }
  }

  // --------------------------------------------------
  // DRAWING CONTROLS
  // --------------------------------------------------

  const startDrawing = () => {
    zoningRequestRef.current++

    coordinatesRef.current = []
    setCoordinates([])
    setPlotArea(null)
    setPerimeter(null)
    setPlotComplete(false)
    setGeometryError(null)
    setRoadFacingEdge(null)
    setSiteCenter(null)

    setZoningLoading(false)
    setZoningError(null)
    setZoningResults([])
    setPartialGisResult(false)

    setIsDrawing(true)

    const plotSource = mapRef.current?.getSource('plot') as
      | maplibregl.GeoJSONSource
      | undefined

    plotSource?.setData(EMPTY_FEATURE_COLLECTION)

    const edgeSource = mapRef.current?.getSource('road-edge') as
      | maplibregl.GeoJSONSource
      | undefined

    edgeSource?.setData(EMPTY_FEATURE_COLLECTION)
  }

  const undoLastPoint = () => {
    if (!isDrawing || coordinatesRef.current.length === 0) return

    const updated = coordinatesRef.current.slice(0, -1)
    updateDraftGeometry(updated)
  }

  const finishDrawing = () => {
    const validation = validatePlotCoordinates(coordinatesRef.current)

    if (!validation.isValid || !validation.polygon) {
      setGeometryError(
        validation.errors.join(' ') || 'The plot boundary is invalid.',
      )
      setPlotArea(null)
      setPerimeter(null)
      setPlotComplete(false)
      return
    }

    setGeometryError(null)
    setPlotArea(validation.areaM2)
    setPerimeter(validation.perimeterM)

    const polygon = validation.polygon
    const insidePoint = turf.pointOnFeature(polygon)

    setSiteCenter(insidePoint.geometry.coordinates as Coordinate)
    setRoadFacingEdge(null)

    const edgeSource = mapRef.current?.getSource('road-edge') as
      | maplibregl.GeoJSONSource
      | undefined

    edgeSource?.setData(EMPTY_FEATURE_COLLECTION)

    setIsDrawing(false)
    setPlotComplete(true)

    void lookupZoning(polygon)
  }

  const clearPlot = () => {
    zoningRequestRef.current++

    setIsDrawing(false)
    setPlotComplete(false)
    setCoordinates([])
    coordinatesRef.current = []
    setPlotArea(null)
    setPerimeter(null)
    setGeometryError(null)
    setRoadFacingEdge(null)
    setSiteCenter(null)

    setZoningLoading(false)
    setZoningError(null)
    setZoningResults([])
    setPartialGisResult(false)

    const plotSource = mapRef.current?.getSource('plot') as
      | maplibregl.GeoJSONSource
      | undefined

    plotSource?.setData(EMPTY_FEATURE_COLLECTION)

    const edgeSource = mapRef.current?.getSource('road-edge') as
      | maplibregl.GeoJSONSource
      | undefined

    edgeSource?.setData(EMPTY_FEATURE_COLLECTION)
  }

  // --------------------------------------------------
  // ROAD FRONTAGE
  // --------------------------------------------------

  const handleRoadEdgeChange = (
    event: ChangeEvent<HTMLSelectElement>,
  ) => {
    const value = event.target.value

    if (value === '') {
      setRoadFacingEdge(null)

      const source = mapRef.current?.getSource('road-edge') as
        | maplibregl.GeoJSONSource
        | undefined

      source?.setData(EMPTY_FEATURE_COLLECTION)
      return
    }

    const edgeIndex = Number(value)

    if (
      !Number.isInteger(edgeIndex) ||
      edgeIndex < 0 ||
      edgeIndex >= coordinates.length
    ) {
      return
    }

    const nextIndex = (edgeIndex + 1) % coordinates.length

    const edge = turf.lineString([
      coordinates[edgeIndex],
      coordinates[nextIndex],
    ])

    const source = mapRef.current?.getSource('road-edge') as
      | maplibregl.GeoJSONSource
      | undefined

    source?.setData(edge)
    setRoadFacingEdge(edgeIndex)
  }

  // --------------------------------------------------
  // DISPLAY HELPERS
  // --------------------------------------------------

  const formatArea = (value: number | null) => {
    if (value === null) return '—'
    return `${(value / 10000).toFixed(4)} ha`
  }

  const formatSquareMeters = (value: number | null) => {
    if (value === null || !Number.isFinite(value)) {
      return 'Not available'
    }

    return `${Math.round(value).toLocaleString()} m²`
  }

  const formatZoneShare = (share: number) => {
    if (share < 0.01) return `${share.toFixed(6)}%`
    if (share < 0.1) return `${share.toFixed(4)}%`
    if (share < 1) return `${share.toFixed(3)}%`
    return `${share.toFixed(1)}%`
  }

  const formatZoneArea = (area: number) => {
    if (area < 0.01) return `${area.toFixed(6)} m²`
    if (area < 1) return `${area.toFixed(3)} m²`
    return `${area.toFixed(2)} m²`
  }

  // --------------------------------------------------
  // FEASIBILITY ENGINE
  // --------------------------------------------------

  const zoningRecords = toZoningRecords(zoningResults)

  const feasibility =
    plotArea !== null && plotArea > 0 && zoningRecords.length > 0
      ? calculateFeasibility({
          siteAreaM2: plotArea,
          zoning: zoningRecords,
        })
      : null

  const dominantZone = zoningResults[0] ?? null

  const zoningCoverage =
    feasibility?.zoningCoveragePercent ??
    zoningResults.reduce((total, zone) => total + zone.share, 0)

  const coverageIsCloseToComplete =
    feasibility?.isCoverageComplete === true

  // GFA and OSR have independent completeness checks.
  const hasCompleteGfaData =
    feasibility !== null &&
    feasibility.hasCompleteGfaData &&
    coverageIsCloseToComplete &&
    !partialGisResult &&
    !zoningError

  const hasCompleteOsrData =
    feasibility !== null &&
    feasibility.hasCompleteOsrData &&
    coverageIsCloseToComplete &&
    !partialGisResult &&
    !zoningError

  const theoreticalGrossFloorArea =
    hasCompleteGfaData ? feasibility.theoreticalGfaM2 : null

  const minimumOpenSpace =
    hasCompleteOsrData ? feasibility.indicativeOpenSpaceM2 : null

  // Keep valid partial estimates visible even if another
  // zoning record contains invalid data.
  const canShowPartialEstimates =
    feasibility !== null &&
    !partialGisResult &&
    !zoningError &&
    zoningResults.length > 0

  const partialGrossFloorArea =
    canShowPartialEstimates && !hasCompleteGfaData
      ? feasibility.partialTheoreticalGfaM2
      : null

  const partialOpenSpace =
    canShowPartialEstimates && !hasCompleteOsrData
      ? feasibility.partialIndicativeOpenSpaceM2
      : null

  const knownFarCoverage =
    canShowPartialEstimates && !hasCompleteGfaData
      ? feasibility.knownFarCoveragePercent
      : null

  const knownOsrCoverage =
    canShowPartialEstimates && !hasCompleteOsrData
      ? feasibility.knownOsrCoveragePercent
      : null

  const unquantifiedFarArea =
    canShowPartialEstimates && !hasCompleteGfaData
      ? feasibility.unquantifiedFarAreaM2
      : null

  const unquantifiedOsrArea =
    canShowPartialEstimates && !hasCompleteOsrData
      ? feasibility.unquantifiedOsrAreaM2
      : null

  const farDisplay =
    dominantZone?.far !== null && dominantZone?.far !== undefined
      ? `${dominantZone.far}:1`
      : 'Not provided'

  const osrDisplay =
    dominantZone?.osr !== null && dominantZone?.osr !== undefined
      ? `${dominantZone.osr}%`
      : 'Not provided'

  // --------------------------------------------------
  // BUILDABLE ENVELOPE
  // --------------------------------------------------

  const buildableEnvelope =
    plotComplete && coordinates.length >= 3
      ? calculateBuildableEnvelope({
          plot: turf.polygon([
            [...coordinates, coordinates[0]],
          ]),
          coordinates,
          roadFacingEdge,
          uniformSetbackM,
          roadSetbackM,
        })
      : null

      // --------------------------------------------------
// CONCEPT GENERATION
// --------------------------------------------------

const concepts = generateConcepts({
  buildablePolygon:
    buildableEnvelope?.buildablePolygon ?? null,
  buildableAreaM2:
    buildableEnvelope?.buildableAreaM2 ?? 0,
  siteAreaM2: plotArea ?? 0,
  indicativeMaxGfaM2: theoreticalGrossFloorArea,
})

const selectedConcept =
  concepts.find(
    (concept) => concept.id === selectedConceptId,
  ) ?? concepts[0] ?? null

  // --------------------------------------------------
  // UPDATE BUILDABLE ENVELOPE ON MAP
  // --------------------------------------------------

  useEffect(() => {
    const source = mapRef.current?.getSource(
      'buildable-envelope',
    ) as maplibregl.GeoJSONSource | undefined

    if (!source) return

    source.setData(
      buildableEnvelope?.buildablePolygon ??
        EMPTY_FEATURE_COLLECTION,
    )
  }, [buildableEnvelope])

  // --------------------------------------------------
  // USER INTERFACE
  // --------------------------------------------------

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">B</div>
          <div>
            <div className="brand-name">BANGKOK BUILDABLE</div>
            <div className="brand-subtitle">URBAN FEASIBILITY STUDIO</div>
          </div>
        </div>

        <div className="topbar-right">
          <span className="location-indicator">
            <span className="status-dot" />
            BANGKOK, THAILAND
          </span>
          <span className="version-label">BETA · 01</span>
        </div>
      </header>

      <section className="workspace">
        <aside className="sidebar">
          <div className="section-eyebrow">PROJECT WORKSPACE</div>

          <h1>Site analysis</h1>

          <p className="intro">
            Explore a site, understand its constraints, and evaluate
            its development potential.
          </p>

          <div className="panel-divider" />

          <div className="section-heading">
            <span>01 / SITE LOCATION</span>
            <span className="section-tag">BANGKOK</span>
          </div>

          <div className="location-card">
            <div className="location-icon">⌖</div>
            <div>
              <strong>Bangkok Metropolitan Area</strong>
              <span>Thailand · Central region</span>
            </div>
          </div>

          <div className="panel-divider" />

          <div className="section-heading">
            <span>02 / PLOT GEOMETRY</span>
            <span className="section-tag">INTERACTIVE</span>
          </div>

          <p className="field-description">
            Draw your site boundary directly on the map. Click to
            place each corner of the plot.
          </p>

          <button
            className="primary-button"
            onClick={startDrawing}
            disabled={isDrawing}
          >
            {isDrawing ? 'Drawing in progress…' : '＋  Draw plot boundary'}
          </button>

          {isDrawing && (
            <div className="drawing-instructions">
              <span className="status-dot" />
              Click the map to add plot corners. Add at least three points.
            </div>
          )}

          <div className="button-row">
            <button
              className="secondary-button"
              onClick={finishDrawing}
              disabled={
                !isDrawing ||
                coordinates.length < 3 ||
                !!geometryError
              }
            >
              Finish drawing
            </button>

            <button
              className="text-button"
              onClick={undoLastPoint}
              disabled={!isDrawing || coordinates.length === 0}
            >
              Undo point
            </button>

            <button
              className="text-button"
              onClick={clearPlot}
              disabled={coordinates.length === 0}
            >
              Clear
            </button>
          </div>

          {geometryError && (
            <div className="result-placeholder" role="alert">
              <strong>Invalid plot boundary</strong>
              <p>{geometryError}</p>
              <p>
                Undo the last point or clear the plot and redraw the
                boundary. The plot must form a valid, non-self-intersecting
                polygon.
              </p>
            </div>
          )}

          <div className="panel-divider" />

          <div className="section-heading">
            <span>03 / SITE MEASUREMENTS</span>
            <span className="section-tag">LIVE</span>
          </div>

          <div className="metric-grid">
            <div className="metric-card">
              <span>LAND AREA</span>
              <strong>{formatArea(plotArea)}</strong>
              <small>
                {plotArea !== null
                  ? `${Math.round(plotArea).toLocaleString()} m²`
                  : 'Draw a plot to calculate'}
              </small>
            </div>

            <div className="metric-card">
              <span>PERIMETER</span>
              <strong>
                {perimeter !== null ? `${perimeter.toFixed(1)} m` : '—'}
              </strong>
              <small>{coordinates.length} boundary points</small>
            </div>
          </div>

          <div className="panel-divider" />

          <div className="section-heading">
            <span>04 / DEVELOPMENT TYPE</span>
            <span className="section-tag">NEXT</span>
          </div>

          <select
            className="development-select"
            value={developmentType}
            onChange={(event) => setDevelopmentType(event.target.value)}
          >
            <option value="Condominium / Residential">
              Condominium / Residential
            </option>
            <option value="Commercial / Office">Commercial / Office</option>
            <option value="Retail / Mixed-use">Retail / Mixed-use</option>
            <option value="Hotel / Hospitality">Hotel / Hospitality</option>
            <option value="Industrial">Industrial</option>
          </select>

          {plotComplete && (
            <>
              <div className="panel-divider" />

              <div className="section-heading">
                <span>05 / ROAD FRONTAGE</span>
                <span className="section-tag">SITE INPUT</span>
              </div>

              <p className="field-description">
                Select the plot boundary that faces the adjoining road.
                The highlighted edge represents your selection.
              </p>

              <select
                className="development-select"
                value={roadFacingEdge === null ? '' : roadFacingEdge}
                onChange={handleRoadEdgeChange}
              >
                <option value="">Select road-facing edge</option>
                {coordinates.map((_, index) => (
                  <option key={index} value={index}>
                    Edge {index + 1}
                  </option>
                ))}
              </select>

              {roadFacingEdge !== null && (
                <div className="drawing-instructions">
                  <span className="status-dot" />
                  Edge {roadFacingEdge + 1} selected as road frontage.
                </div>
              )}

              {siteCenter && (
                <div className="location-card">
                  <div>
                    <strong>Point inside selected plot</strong>
                    <span>
                      {siteCenter[1].toFixed(6)}° N,{' '}
                      {siteCenter[0].toFixed(6)}° E
                    </span>
                  </div>
                </div>
              )}
            </>
          )}

          {plotComplete && (
            <>
              <div className="panel-divider" />

              <div className="section-heading">
                <span>06 / SETBACK ASSUMPTIONS</span>
                <span className="section-tag">SCENARIO INPUT</span>
              </div>

              <p className="field-description">
                Adjustable test values only. These are not verified Bangkok legal requirements.
              </p>

              <label className="field-description">
                General setback (metres)
              </label>
              <input
                className="development-select"
                type="number"
                min="0"
                step="0.5"
                value={uniformSetbackM}
                onChange={(event) =>
                  setUniformSetbackM(Math.max(0, Number(event.target.value)))
                }
              />

              <label className="field-description">
                Road-facing setback (metres)
              </label>
              <input
                className="development-select"
                type="number"
                min="0"
                step="0.5"
                value={roadSetbackM}
                onChange={(event) =>
                  setRoadSetbackM(Math.max(0, Number(event.target.value)))
                }
              />
            </>
          )}

          <p className="disclaimer">
            Zoning lookup uses BMA draft fourth-revision comprehensive-plan
            data. It is not a confirmation of currently enforceable
            regulations.
          </p>
        </aside>

        <section className="map-section">
          <div className="map-toolbar">
            <div>
              <span className="map-eyebrow">SITE EXPLORER</span>
              <strong>Bangkok, Thailand</strong>
            </div>

            <div className="map-toolbar-right">
              <span className="map-live-dot" />
              <span>INTERACTIVE MAP</span>
            </div>
          </div>

          <div className="map-container" ref={mapContainer} />

          <div className="map-legend zoning-map-legend">
            <div className="legend-row">
              <span className="zoning-swatch residential-swatch" />
              <span>Residential</span>
              <span className="zoning-swatch commercial-swatch" />
              <span>Commercial</span>
              <span className="zoning-swatch industrial-swatch" />
              <span>Industrial</span>
            </div>

            <div className="legend-row">
              <span className="zoning-swatch agricultural-swatch" />
              <span>Agricultural</span>
              <span className="zoning-swatch government-swatch" />
              <span>Government</span>
              <span className="zoning-swatch military-swatch" />
              <span>Military</span>
            </div>

            <div className="legend-row">
              <span className="legend-swatch" />
              <span>Selected plot</span>
              <span className="road-edge-swatch" />
              <span>Road-facing edge</span>
              <span
                style={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  background: '#22c55e',
                  border: '1px solid #15803d',
                  borderRadius: 2,
                }}
              />
              <span>Buildable envelope</span>
            </div>

            <div className="overlay-status">
              <span className={`overlay-status-dot ${overlayStatus}`} />
              <span>{overlayMessage}</span>
              <span className="draft-overlay-label">DRAFT PLAN</span>
            </div>
          </div>

          <div className="map-hint">
            {isDrawing
              ? `DRAWING · ${coordinates.length} POINTS`
              : plotComplete
                ? 'SITE BOUNDARY SAVED'
                : 'SELECT A SITE TO BEGIN'}
          </div>
        </section>

        <aside className="results-panel">
          <div className="section-eyebrow">FEASIBILITY REPORT</div>

          <h2>
            Development
            <br />
            potential
          </h2>

          <p className="results-intro">
            Planning metrics and development constraints identified
            from the selected site.
          </p>

          <div className="panel-divider" />

          <div className="result-item">
            <span>FAR</span>
            <strong>{farDisplay}</strong>
            <small>Floor area ratio · draft plan</small>
          </div>

          <div className="result-item">
            <span>OSR</span>
            <strong>{osrDisplay}</strong>
            <small>Open space ratio · draft plan</small>
          </div>

          <div className="result-item">
            <span>MAX. HEIGHT</span>
            <strong>—</strong>
            <small>Not available in this GIS layer</small>
          </div>

          <div className="panel-divider" />

          <div className="section-heading">
            <span>LAND-USE CLASSIFICATION</span>
            <span className="section-tag">
              {zoningLoading
                ? 'LOADING'
                : zoningResults.length > 0
                  ? 'GIS RESULT'
                  : 'AWAITING'}
            </span>
          </div>

          {zoningLoading && (
            <div className="result-placeholder">
              <strong>Querying BMA planning data…</strong>
              <p>
                Checking the drawn polygon against the draft land-use layer.
              </p>
            </div>
          )}

          {zoningError && !zoningLoading && (
            <div className="result-placeholder">
              <strong>
                {zoningResults.length > 0
                  ? 'Partial zoning result'
                  : 'Zoning lookup unavailable'}
              </strong>
              <p>{zoningError}</p>
            </div>
          )}

          {!zoningLoading && !zoningError && zoningResults.length === 0 && (
            <div className="result-placeholder">
              <div className="result-placeholder-icon">⌂</div>
              <strong>
                {plotComplete ? 'No zoning result yet' : 'Awaiting site geometry'}
              </strong>
              <p>
                {plotComplete
                  ? 'No intersecting land-use classification was found.'
                  : 'Draw a plot on the map to begin your feasibility analysis.'}
              </p>
            </div>
          )}

          {zoningResults.length > 0 && (
            <>
              <div className="result-placeholder">
                <strong>{dominantZone?.description}</strong>
                <p>
                  Zone code: {dominantZone?.code}
                  <br />
                  Area code: {dominantZone?.areaCode ?? 'Not available'}
                  <br />
                  Covers{' '}
                  {dominantZone
                    ? formatZoneShare(dominantZone.share)
                    : '—'}{' '}
                  of the drawn plot.
                </p>
              </div>

              <div className="zone-list">
                <strong>All intersecting zones</strong>

                {zoningResults.map((zone, index) => {
                  const isTinySliver = zone.share < 0.1

                  return (
                    <div
                      className="zone-row"
                      key={`${zone.code}-${zone.areaCode}-${index}`}
                    >
                      <div>
                        <span>
                          {zone.code} · {zone.areaCode}
                        </span>
                        <small>
                          {zone.description} · {formatZoneArea(zone.area)}
                        </small>
                        {isTinySliver && (
                          <small>
                            Small intersection — verify boundary
                          </small>
                        )}
                      </div>

                      <strong>{formatZoneShare(zone.share)}</strong>
                    </div>
                  )
                })}
              </div>

              <div className="result-item">
                <span>ZONING COVERAGE</span>
                <strong>{zoningCoverage.toFixed(4)}%</strong>
                <small>Sum of returned land-use intersections</small>
              </div>

              <div className="panel-divider" />

              <div className="section-heading">
                <span>INDICATIVE SITE CAPACITY</span>
                <span className="section-tag">DRAFT DATA</span>
              </div>

              <div className="result-item">
                <span>WHOLE-SITE THEORETICAL GFA</span>
                <strong>
                  {formatSquareMeters(theoreticalGrossFloorArea)}
                </strong>
                <small>
                  {hasCompleteGfaData
                    ? 'Calculated from complete zoning coverage and valid FAR values.'
                    : 'Requires complete zoning coverage and valid FAR data for every intersecting zone.'}
                </small>
              </div>

              <div className="result-item">
                <span>WHOLE-SITE OSR-BASED OPEN SPACE</span>
                <strong>
                  {formatSquareMeters(minimumOpenSpace)}
                </strong>
                <small>
                  {hasCompleteOsrData
                    ? 'Indicative calculation using the FAR and OSR of every intersecting zone.'
                    : 'Requires complete zoning coverage and valid FAR and OSR data for every intersecting zone.'}
                </small>
              </div>

              {(!hasCompleteGfaData || !hasCompleteOsrData) &&
                canShowPartialEstimates && (
                  <>
                    <div className="panel-divider" />

                    <div className="section-heading">
                      <span>PARTIAL CAPACITY ESTIMATE</span>
                      <span className="section-tag">KNOWN DATA ONLY</span>
                    </div>

                    <div className="result-placeholder">
                      <strong>Partial calculations only</strong>
                      <p>
                        The following estimates use only zones with valid
                        area and the required planning values. They do not
                        represent whole-site development capacity.
                      </p>
                    </div>

                    {!hasCompleteGfaData && (
                      <>
                        <div className="result-item">
                          <span>PARTIAL THEORETICAL GFA</span>
                          <strong>
                            {formatSquareMeters(partialGrossFloorArea)}
                          </strong>
                          <small>
                            Calculated only from zones with valid FAR data.
                          </small>
                        </div>

                        <div className="result-item">
                          <span>KNOWN FAR COVERAGE</span>
                          <strong>{knownFarCoverage?.toFixed(2)}%</strong>
                          <small>
                            {formatSquareMeters(
                              feasibility?.knownFarAreaM2 ?? null,
                            )}{' '}
                            of the selected site has usable FAR data.
                          </small>
                        </div>

                        <div className="result-item">
                          <span>UNQUANTIFIED FAR AREA</span>
                          <strong>
                            {formatSquareMeters(unquantifiedFarArea)}
                          </strong>
                          <small>
                            Area without usable FAR information.
                          </small>
                        </div>
                      </>
                    )}

                    {!hasCompleteOsrData && (
                      <>
                        <div className="result-item">
                          <span>PARTIAL OSR-DERIVED OPEN SPACE</span>
                          <strong>
                            {formatSquareMeters(partialOpenSpace)}
                          </strong>
                          <small>
                            Indicative estimate for zones with valid FAR
                            and OSR data.
                          </small>
                        </div>

                        <div className="result-item">
                          <span>KNOWN OSR COVERAGE</span>
                          <strong>{knownOsrCoverage?.toFixed(2)}%</strong>
                          <small>
                            {formatSquareMeters(
                              feasibility?.knownOsrAreaM2 ?? null,
                            )}{' '}
                            of the selected site has usable FAR and OSR data.
                          </small>
                        </div>

                        <div className="result-item">
                          <span>UNQUANTIFIED OSR AREA</span>
                          <strong>
                            {formatSquareMeters(unquantifiedOsrArea)}
                          </strong>
                          <small>
                            Area without usable FAR or OSR information.
                          </small>
                        </div>
                      </>
                    )}

                    <p className="disclaimer">
                      Partial estimates are not whole-site development
                      entitlements. Missing values are not assumed to be
                      zero. OSR-derived figures are indicative and require
                      verification against applicable regulations.
                    </p>
                  </>
                )}

              {(!hasCompleteGfaData || !hasCompleteOsrData) &&
                !canShowPartialEstimates && (
                  <div className="result-placeholder">
                    <strong>Capacity calculation incomplete</strong>
                    <p>
                      Complete zoning coverage and valid planning data are
                      required. Partial estimates are hidden because the
                      GIS result is incomplete or the zoning lookup failed.
                    </p>
                  </div>
                )}

              {feasibility?.warnings.map((warning, index) => (
                <div className="result-placeholder" key={index}>
                  <strong>Data-quality warning</strong>
                  <p>{warning}</p>
                </div>
              ))}

              <p className="disclaimer">
                Indicative calculations only. A plot crossing multiple zones
                requires further regulatory interpretation. These figures do
                not account for setbacks, height limits, road-width
                restrictions, bonuses or other conditions. The draft GIS
                data is not confirmation of current legal entitlements.
              </p>
            </>
          )}

          {buildableEnvelope && (
            <>
              <div className="panel-divider" />

              <div className="section-heading">
                <span>BUILDABLE ENVELOPE</span>
                <span className="section-tag">SCENARIO</span>
              </div>

              <div className="result-item">
                <span>BUILDABLE AREA</span>
                <strong>
                  {formatSquareMeters(buildableEnvelope.buildableAreaM2)}
                </strong>
                <small>Area remaining after assumed setbacks</small>
              </div>

              <div className="result-item">
                <span>EXCLUDED AREA</span>
                <strong>
                  {formatSquareMeters(buildableEnvelope.excludedAreaM2)}
                </strong>
              </div>

              <div className="result-item">
                <span>BUILDABLE SITE SHARE</span>
                <strong>
                  {buildableEnvelope.buildablePercentage.toFixed(1)}%
                </strong>
              </div>

              {buildableEnvelope.warnings.map((warning, index) => (
                <div className="result-placeholder" key={index}>
                  <strong>Assumption / data warning</strong>
                  <p>{warning}</p>
                </div>
              ))}
            </>
          )}

          <div className="panel-divider" />

                    <div className="panel-divider" />

          {/* CONCEPT GENERATION */}

          <div className="section-heading">
            <span>07 / DESIGN CONCEPTS</span>
            <span className="section-tag">
              {concepts.length > 0 ? 'GENERATED' : 'AWAITING'}
            </span>
          </div>

          {concepts.length === 0 ? (
            <div className="result-placeholder">
              <strong>Concepts not available</strong>
              <p>
                Complete a valid plot boundary and generate a
                buildable envelope before exploring building concepts.
              </p>
            </div>
          ) : (
            <>
              <p className="field-description">
                Explore two preliminary building-massing strategies
                generated from the available buildable area.
              </p>

              {concepts.map((concept, index) => (
                <button
                  key={concept.id}
                  type="button"
                  onClick={() => setSelectedConceptId(concept.id)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '16px',
                    marginBottom: '12px',
                    borderRadius: '8px',
                    border:
                      selectedConcept?.id === concept.id
                        ? '2px solid #8b5cf6'
                        : '1px solid #d6d3d1',
                    background:
                      selectedConcept?.id === concept.id
                        ? 'rgba(139, 92, 246, 0.07)'
                        : 'transparent',
                    cursor: 'pointer',
                    color: 'inherit',
                  }}
                >
                  <span
                    style={{
                      display: 'block',
                      fontSize: '10px',
                      letterSpacing: '1px',
                      marginBottom: '8px',
                      opacity: 0.65,
                    }}
                  >
                    CONCEPT 0{index + 1}
                  </span>

                  <strong
                    style={{
                      display: 'block',
                      fontSize: '15px',
                      marginBottom: '6px',
                    }}
                  >
                    {concept.name}
                  </strong>

                  <span
                    style={{
                      display: 'block',
                      fontSize: '12px',
                      lineHeight: 1.5,
                      opacity: 0.7,
                    }}
                  >
                    {concept.description}
                  </span>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: '12px',
                      marginTop: '14px',
                    }}
                  >
                    <span>
                      <small>FLOORS</small>
                      <strong style={{ display: 'block' }}>
                        {concept.floors}
                      </strong>
                    </span>

                    <span>
                      <small>GROSS FLOOR AREA</small>
                      <strong style={{ display: 'block' }}>
                        {Math.round(
                          concept.grossFloorAreaM2,
                        ).toLocaleString()} m²
                      </strong>
                    </span>

                    <span>
                      <small>FOOTPRINT</small>
                      <strong style={{ display: 'block' }}>
                        {Math.round(
                          concept.footprintAreaM2,
                        ).toLocaleString()} m²
                      </strong>
                    </span>

                    <span>
                      <small>SITE COVERAGE</small>
                      <strong style={{ display: 'block' }}>
                        {concept.siteCoveragePercent.toFixed(1)}%
                      </strong>
                    </span>
                  </div>

                  <span
                    style={{
                      display: 'block',
                      marginTop: '12px',
                      fontSize: '10px',
                      letterSpacing: '0.8px',
                      fontWeight: 700,
                    }}
                  >
                    {selectedConcept?.id === concept.id
                      ? '✓ SELECTED'
                      : 'SELECT CONCEPT'}
                  </span>
                </button>
              ))}

              {selectedConcept && (
                <>
                  <div className="panel-divider" />

                  <div className="section-heading">
                    <span>CONCEPT VALIDATION</span>
                    <span className="section-tag">
                      {selectedConcept.validation.status.toUpperCase()}
                    </span>
                  </div>

                  <div className="result-item">
                    <span>SELECTED DESIGN</span>
                    <strong>{selectedConcept.name}</strong>
                  </div>

                  {selectedConcept.validation.checks.map(
                    (check, index) => (
                      <div
                        className="result-placeholder"
                        key={`${check.name}-${index}`}
                      >
                        <strong>
                          {check.status === 'pass'
                            ? '✓ '
                            : check.status === 'fail'
                              ? '✕ '
                              : '⚠ '}
                          {check.name}
                        </strong>
                        <p>{check.detail}</p>
                      </div>
                    ),
                  )}

                  <p className="disclaimer">
                    Conceptual massing only. Floor counts and
                    building footprints are design assumptions,
                    not verified planning permissions. Geometry,
                    height, fire access, parking and other
                    regulatory requirements require further
                    validation.
                  </p>
                </>
              )}
            </>
          )}

          <div className="panel-divider" />

          <div className="result-item">
            <span>SELECTED DEVELOPMENT</span>
            <strong className="development-result">
              {developmentType}
            </strong>
            <small>User-selected project type</small>
          </div>

          <div className="report-footer">
            <span>DATA-DRIVEN DESIGN</span>
            <span>BB / 001</span>
          </div>
        </aside>
      </section>
    </main>
  )
}

export default App
