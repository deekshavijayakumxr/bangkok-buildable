
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Feature, Polygon, MultiPolygon } from 'geojson'

type PolygonFeature = Feature<Polygon | MultiPolygon>

type Props = {
  plot: PolygonFeature | null
  envelope: PolygonFeature | null
  concept: PolygonFeature | null
  conceptName?: string
  conceptualHeightM?: number
}

type OsmElement = {
  type: 'way'
  id: number
  nodes?: number[]
  geometry?: { lat: number; lon: number }[]
  tags?: Record<string, string>
}

type OsmResponse = {
  elements?: OsmElement[]
}

const OSM_ENDPOINT = 'https://overpass-api.de/api/interpreter'

function getCoordinates(
  feature: PolygonFeature,
): number[][][][] {
  const geometry = feature.geometry

  return geometry.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry.coordinates
}

function getBounds(feature: PolygonFeature) {
  const points = getCoordinates(feature).flat(2)

  return {
    minLon: Math.min(...points.map((p) => p[0])),
    maxLon: Math.max(...points.map((p) => p[0])),
    minLat: Math.min(...points.map((p) => p[1])),
    maxLat: Math.max(...points.map((p) => p[1])),
  }
}

function makeProjector(centerLon: number, centerLat: number) {
  const cosLat = Math.cos((centerLat * Math.PI) / 180)

  return ([lon, lat]: number[]): [number, number] => [
    (lon - centerLon) * 111320 * cosLat,
    (lat - centerLat) * 110540,
  ]
}

function makeShape(
  rings: number[][][],
  project: (point: number[]) => [number, number],
) {
  if (!rings.length || rings[0].length < 4) return null

  const outer = rings[0].slice(0, -1).map(project)
  const shape = new THREE.Shape()

  shape.moveTo(outer[0][0], outer[0][1])

  for (let i = 1; i < outer.length; i += 1) {
    shape.lineTo(outer[i][0], outer[i][1])
  }

  shape.closePath()

  for (const ring of rings.slice(1)) {
    const points = ring.slice(0, -1).map(project)
    if (points.length < 3) continue

    const hole = new THREE.Path()
    hole.moveTo(points[0][0], points[0][1])

    for (let i = 1; i < points.length; i += 1) {
      hole.lineTo(points[i][0], points[i][1])
    }

    hole.closePath()
    shape.holes.push(hole)
  }

  return shape
}

function addPolygon(
  group: THREE.Group,
  feature: PolygonFeature,
  project: (point: number[]) => [number, number],
  material: THREE.Material,
  height = 0,
) {
  for (const polygon of getCoordinates(feature)) {
    const shape = makeShape(polygon, project)
    if (!shape) continue

    const geometry = height > 0
      ? new THREE.ExtrudeGeometry(shape, {
          depth: height,
          bevelEnabled: false,
          curveSegments: 1,
        })
      : new THREE.ShapeGeometry(shape)

    geometry.rotateX(-Math.PI / 2)

    const mesh = new THREE.Mesh(geometry, material)
    mesh.castShadow = height > 0
    mesh.receiveShadow = true
    group.add(mesh)
  }
}

function addOutline(
  group: THREE.Group,
  feature: PolygonFeature,
  project: (point: number[]) => [number, number],
  color: number,
  height = 0.15,
) {
  const material = new THREE.LineBasicMaterial({ color })

  for (const polygon of getCoordinates(feature)) {
    const ring = polygon[0]
    if (!ring || ring.length < 2) continue

    const points = ring.map((coordinate) => {
      const [x, y] = project(coordinate)
      return new THREE.Vector3(x, height, -y)
    })

    const geometry = new THREE.BufferGeometry().setFromPoints(points)
    group.add(new THREE.Line(geometry, material))
  }
}

function addRoad(
  group: THREE.Group,
  coordinates: number[][],
  project: (point: number[]) => [number, number],
) {
  if (coordinates.length < 2) return

  const points = coordinates.map((coordinate) => {
    const [x, y] = project(coordinate)
    return new THREE.Vector3(x, 0.08, -y)
  })

  const geometry = new THREE.BufferGeometry().setFromPoints(points)
  const line = new THREE.Line(
    geometry,
    new THREE.LineBasicMaterial({
      color: 0x737d89,
      transparent: true,
      opacity: 0.85,
    }),
  )

  group.add(line)
}

function addOsmBuilding(
  group: THREE.Group,
  element: OsmElement,
  project: (point: number[]) => [number, number],
) {
  const coordinates = element.geometry
  if (!coordinates || coordinates.length < 4) return

  const ring = coordinates.map((point) => [point.lon, point.lat])
  const shape = makeShape([ring], project)
  if (!shape) return

  const tags = element.tags ?? {}
  const recordedHeight = Number.parseFloat(tags.height ?? '')
  const recordedLevels = Number.parseFloat(
    tags['building:levels'] ?? '',
  )

  const hasRecordedHeight =
    Number.isFinite(recordedHeight) && recordedHeight > 0

  const hasRecordedLevels =
    Number.isFinite(recordedLevels) && recordedLevels > 0

  const height = hasRecordedHeight
    ? recordedHeight
    : hasRecordedLevels
      ? recordedLevels * 3.2
      : 6.4

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    curveSegments: 1,
  })

  geometry.rotateX(-Math.PI / 2)

  const material = new THREE.MeshStandardMaterial({
    color: hasRecordedHeight || hasRecordedLevels
      ? 0x65727e
      : 0x89919b,
    roughness: 0.92,
  })

  const building = new THREE.Mesh(geometry, material)
  building.castShadow = true
  building.receiveShadow = true
  group.add(building)
}

export default function Scene3D({
  plot,
  envelope,
  concept,
  conceptName = 'Selected concept',
  conceptualHeightM = 25.6,
}: Props) {
  const mountRef = useRef<HTMLDivElement>(null)
  const [contextStatus, setContextStatus] = useState(
    'Waiting for a site boundary',
  )
  const [buildingCount, setBuildingCount] = useState(0)
  const [heightNote, setHeightNote] = useState(
    'Surrounding building heights may be estimated',
  )

  useEffect(() => {
    const mount = mountRef.current
    if (!mount || !plot) return

    let cancelled = false
    let frameId = 0

    const bounds = getBounds(plot)
    const centerLon = (bounds.minLon + bounds.maxLon) / 2
    const centerLat = (bounds.minLat + bounds.maxLat) / 2
    const project = makeProjector(centerLon, centerLat)

    const width = Math.max(
      120,
      (bounds.maxLon - bounds.minLon) * 111320 *
        Math.cos((centerLat * Math.PI) / 180) + 100,
    )

    const depth = Math.max(
      120,
      (bounds.maxLat - bounds.minLat) * 110540 + 100,
    )

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x111820)
    scene.fog = new THREE.Fog(0x111820, 260, 650)

    const camera = new THREE.PerspectiveCamera(
      42,
      mount.clientWidth / mount.clientHeight,
      0.1,
      2000,
    )

    camera.position.set(width * 0.75, width * 0.75, depth * 0.9)

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
    })

    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(mount.clientWidth, mount.clientHeight)
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.15

    mount.replaceChildren(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.06
    controls.maxPolarAngle = Math.PI / 2.05
    controls.minDistance = 25
    controls.maxDistance = 600
    controls.target.set(0, 0, 0)

    scene.add(new THREE.HemisphereLight(0xdce8ff, 0x39414a, 2.1))

    const sunlight = new THREE.DirectionalLight(0xffe5c2, 3.1)
    sunlight.position.set(-100, 180, 100)
    sunlight.castShadow = true
    sunlight.shadow.mapSize.set(2048, 2048)
    scene.add(sunlight)

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(width * 4, depth * 4),
      new THREE.MeshStandardMaterial({
        color: 0x202a31,
        roughness: 1,
      }),
    )

    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.08
    ground.receiveShadow = true
    scene.add(ground)

    const grid = new THREE.GridHelper(
      Math.max(width, depth) * 2,
      Math.max(10, Math.round(Math.max(width, depth) / 10)),
      0x46515b,
      0x303b44,
    )

    grid.position.y = -0.04
    scene.add(grid)

    const contextGroup = new THREE.Group()
    scene.add(contextGroup)

    const plotMaterial = new THREE.MeshStandardMaterial({
      color: 0x9c83e9,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      roughness: 0.65,
    })

    const envelopeMaterial = new THREE.MeshStandardMaterial({
      color: 0x39c879,
      transparent: true,
      opacity: 0.30,
      side: THREE.DoubleSide,
      depthWrite: false,
    })

    const conceptMaterial = new THREE.MeshStandardMaterial({
      color: 0xb9a3ff,
      roughness: 0.52,
      metalness: 0.08,
    })

    addPolygon(contextGroup, plot, project, plotMaterial)
    addOutline(contextGroup, plot, project, 0xbba5ff, 0.18)

    if (envelope) {
      addPolygon(contextGroup, envelope, project, envelopeMaterial)
      addOutline(contextGroup, envelope, project, 0x4be28a, 0.24)
    }

    if (concept) {
      addPolygon(
        contextGroup,
        concept,
        project,
        conceptMaterial,
        Math.max(3.2, conceptualHeightM),
      )
    }

    const resize = () => {
      if (!mount || !renderer) return

      const w = mount.clientWidth
      const h = mount.clientHeight
      if (!w || !h) return

      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }

    const observer = new ResizeObserver(resize)
    observer.observe(mount)

    const animate = () => {
      if (cancelled) return

      controls.update()
      renderer.render(scene, camera)
      frameId = requestAnimationFrame(animate)
    }

    animate()

    const loadContext = async () => {
      setContextStatus('Loading nearby OpenStreetMap context…')

      const paddingLon = 0.002
      const paddingLat = 0.0018

      const south = bounds.minLat - paddingLat
      const west = bounds.minLon - paddingLon
      const north = bounds.maxLat + paddingLat
      const east = bounds.maxLon + paddingLon

      const query = `
        [out:json][timeout:20];
        (
          way["building"](${south},${west},${north},${east});
          way["highway"](${south},${west},${north},${east});
        );
        out geom;
      `

      try {
        const response = await fetch(OSM_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: `data=${encodeURIComponent(query)}`,
        })

        if (!response.ok) {
          throw new Error(`OpenStreetMap returned HTTP ${response.status}`)
        }

        const data = (await response.json()) as OsmResponse
        if (cancelled) return

        let buildings = 0
        let roads = 0
        let estimated = 0

        for (const element of data.elements ?? []) {
          if (!element.geometry) continue

          if (element.tags?.building) {
            addOsmBuilding(contextGroup, element, project)
            buildings += 1

            const tags = element.tags
            const hasHeight =
              Number.parseFloat(tags.height ?? '') > 0 ||
              Number.parseFloat(tags['building:levels'] ?? '') > 0

            if (!hasHeight) estimated += 1
          }

          if (element.tags?.highway) {
            addRoad(
              contextGroup,
              element.geometry.map((point) => [point.lon, point.lat]),
              project,
            )
            roads += 1
          }
        }

        setBuildingCount(buildings)
        setContextStatus(
          `${buildings} nearby buildings and ${roads} road segments loaded`,
        )
        setHeightNote(
          estimated > 0
            ? `${estimated} surrounding buildings use estimated 2-storey massing because OSM height data is missing`
            : 'Surrounding building heights use recorded OSM height or level tags where available',
        )
      } catch (error) {
        if (cancelled) return

        setContextStatus(
          error instanceof Error
            ? `Context unavailable: ${error.message}`
            : 'Nearby context could not be loaded',
        )
      }
    }

    void loadContext()

    return () => {
      cancelled = true
      cancelAnimationFrame(frameId)
      observer.disconnect()
      controls.dispose()
      renderer.dispose()

      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
          object.geometry.dispose()

          const materials = Array.isArray(object.material)
            ? object.material
            : [object.material]

          materials.forEach((material) => material.dispose())
        }
      })

      mount.replaceChildren()
    }
  }, [plot, envelope, concept, conceptualHeightM])

  if (!plot) {
    return (
      <div className="scene3d-empty">
        Draw and complete a plot boundary to generate the 3D site model.
      </div>
    )
  }

  return (
    <section className="scene3d-panel">
      <div className="scene3d-header">
        <div>
          <span className="scene3d-eyebrow">SITE MODEL / 3D</span>
          <strong>{conceptName}</strong>
        </div>
        <span className="scene3d-status">{contextStatus}</span>
      </div>

      <div ref={mountRef} className="scene3d-canvas" />

      <div className="scene3d-legend">
        <span><i className="legend-plot" /> Plot boundary</span>
        <span><i className="legend-envelope" /> Buildable envelope</span>
        <span><i className="legend-concept" /> Proposed concept</span>
        <span><i className="legend-context" /> Existing context</span>
      </div>

      <div className="scene3d-footnote">
        {buildingCount} surrounding buildings detected. {heightNote}.
        Proposed building height is conceptual, not a legal height limit.
      </div>
    </section>
  )
}
