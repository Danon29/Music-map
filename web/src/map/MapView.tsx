import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Map, useControl } from 'react-map-gl/maplibre'
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl'
import { MapboxOverlay, type MapboxOverlayProps } from '@deck.gl/mapbox'
import { ArcLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import Supercluster from 'supercluster'
import { useCities, useCountries, useGenres, usePlaces, type City } from '../api'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { MAP_THEMES, useTheme, type Theme } from '../theme'
import { useTourStore } from '../tour/tourStore'

const BASEMAP = 'https://basemaps.cartocdn.com/gl/dark-matter-nolabels-gl-style/style.json'
const RUSSIA = { longitude: 100, latitude: 62, zoom: 2.1 }

/**
 * How far the map can be moved and zoomed out: a box around Russia. The camera cannot leave it, which also sets
 * the furthest zoom-out to "the whole box fits the window". The numbers are
 * west, south, east, north.
 *
 * The east edge is past 180°: the country crosses the 180th meridian, and
 * Chukotka's far end lies at about 190°. The west edge is well beyond the
 * border (Kaliningrad is at 20°) on purpose: the sidebar covers the left
 * quarter of a wide screen, and without the spare room the western cities
 * could not be dragged out from under it at the furthest zoom-out.
 */
const RUSSIA_BOUNDS: [number, number, number, number] = [-35, 30, 195, 84]

/** The stock style and the outline of the country, loaded once for both themes. */
function useBasemapSource() {
  return useQuery({
    queryKey: ['basemap'],
    staleTime: Infinity,
    queryFn: async () => {
      const res = await fetch(BASEMAP)
      if (!res.ok) throw new Error(`Подложка не загрузилась: ${res.status}`)
      const style: StyleSpecification = await res.json()
      // Without the outline file the map still works, as a plain world map.
      const outline: GeoJSON.GeoJSON | null = await fetch(`${import.meta.env.BASE_URL}russia.geojson`).then(
        (r) => (r.ok ? r.json() : null),
        () => null,
      )
      return { style, outline }
    },
  })
}

/**
 * The basemap restyled for a theme: no political borders at all, the country
 * as the only lit land, the rest of the world close to the colour of the sea,
 * roads only as faint hints.
 */
function restyle(style: StyleSpecification, outline: GeoJSON.GeoJSON | null, theme: Theme): StyleSpecification {
  const c = MAP_THEMES[theme]
  const layers = style.layers
    .filter((l) => !('source-layer' in l && l['source-layer'] === 'boundaries') && !/boundar|admin/.test(l.id))
    .map((l) => {
      const sourceLayer = 'source-layer' in l ? l['source-layer'] : undefined
      if (l.type === 'background') {
        return { ...l, paint: { ...l.paint, 'background-color': outline ? c.elsewhere : c.land } }
      }
      if (l.type === 'fill' && l.id === 'water') {
        // No outline: in lake country thousands of outlined lakes turn into noise.
        return { ...l, paint: { ...l.paint, 'fill-color': c.water } }
      }
      if (l.type === 'fill' && sourceLayer === 'landuse') {
        // The stock style paints land cover near-black, which reads as stains.
        return { ...l, layout: { ...l.layout, visibility: 'none' as const } }
      }
      if (l.type === 'fill' && sourceLayer === 'buildings') return { ...l, paint: { ...l.paint, 'fill-color': c.building } }
      if (l.type === 'line' && sourceLayer === 'water') return { ...l, paint: { ...l.paint, 'line-color': c.water } }
      if (l.type === 'line' && (sourceLayer === 'roads' || sourceLayer === 'landuse')) {
        return { ...l, paint: { ...l.paint, 'line-color': c.road } }
      }
      return l
    })
  if (!outline) return { ...style, layers }

  // The country fill goes right above the background, so lakes, rivers and
  // roads stay on top. There is no outline layer: the polygon is cut at the
  // 180th meridian, and a line would draw that cut across Chukotka.
  const background = layers.findIndex((l) => l.type === 'background')
  layers.splice(background + 1, 0, {
    id: 'country-fill',
    type: 'fill',
    source: 'country',
    paint: { 'fill-color': c.land },
  })
  return { ...style, sources: { ...style.sources, country: { type: 'geojson', data: outline } }, layers }
}

/** The part of the map hidden under the panels, so the camera centres on what is visible. */
function panelPadding(cityOpen: boolean) {
  if (window.innerWidth >= 640) return { left: 340, right: cityOpen ? 400 : 0, top: 0, bottom: 0 }
  return { left: 0, right: 0, top: 170, bottom: cityOpen ? Math.round(window.innerHeight * 0.55) : 0 }
}

type RGB = [number, number, number]

function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Dark text on light circles, white on dark ones. */
function textOn([r, g, b]: RGB): RGB {
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? [10, 10, 15] : [255, 255, 255]
}

/** Circle radius in pixels for n artists. */
function radius(n: number) {
  return Math.min(30, 5 + Math.sqrt(n) * 1.3)
}

/** What a cluster knows about the cities inside it. */
type ClusterProps = {
  artists: number
  /** Artists per dominant genre of the cities, to colour the cluster. */
  genres: Record<string, number>
  /** The biggest city, which gives the cluster its name. */
  topName: string
  topCount: number
}

/** One circle on the map: a single city or a cluster of nearby cities. */
type Marker = {
  key: string
  lon: number
  lat: number
  artists: number
  genre: string
  label: string
  /** Set for a single city. */
  city?: City
  /** Set for a cluster. */
  clusterId?: number
  cities: number
}

/** A city of the tour route with its place in it, from 1. */
type TourStop = { city: City; order: number }
/** The trip between two consecutive stops. */
type TourLeg = { from: City; to: City }

function buildIndex(cities: City[]) {
  const index = new Supercluster<City, ClusterProps>({
    radius: 60,
    maxZoom: 9,
    map: (c) => ({
      artists: c.artist_count,
      genres: { [c.top_genre]: c.artist_count },
      topName: c.name,
      topCount: c.artist_count,
    }),
    reduce: (acc, props) => {
      acc.artists += props.artists
      // `acc` starts as the first point's own object: copy before adding to it.
      acc.genres = { ...acc.genres }
      for (const [slug, n] of Object.entries(props.genres)) acc.genres[slug] = (acc.genres[slug] ?? 0) + n
      if (props.topCount > acc.topCount) {
        acc.topCount = props.topCount
        acc.topName = props.topName
      }
    },
  })
  index.load(
    cities.map((c) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      properties: c,
    })),
  )
  return index
}

function markersAt(index: Supercluster<City, ClusterProps>, zoom: number): Marker[] {
  const markers = index.getClusters([-180, -85, 180, 85], zoom).map((f): Marker => {
    const [lon, lat] = f.geometry.coordinates
    if ('cluster' in f.properties) {
      const p = f.properties
      const genre = Object.entries(p.genres).sort((a, b) => b[1] - a[1])[0][0]
      return {
        key: `cluster-${p.cluster_id}`,
        lon,
        lat,
        artists: p.artists,
        genre,
        label: `${p.topName} +${p.point_count - 1}`,
        clusterId: p.cluster_id,
        cities: p.point_count,
      }
    }
    const city = f.properties
    return {
      key: `city-${city.id}`,
      lon,
      lat,
      artists: city.artist_count,
      genre: city.top_genre,
      label: city.name,
      city,
      cities: 1,
    }
  })
  // Small circles are drawn last, on top of big ones.
  return markers.sort((a, b) => b.artists - a.artists)
}

type Box = [number, number, number, number]
type Label = { marker: Marker; /** Pixels from the circle centre to the label centre; negative is above. */ dy: number }

const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]

/**
 * Labels that fit on screen without covering each other or another circle.
 * A label goes above its circle, or below if there is no room above. Markers
 * come sorted by artist count, so the bigger one is placed first; the
 * selected city is placed before all.
 */
function fitLabels(map: MapLibreMap, markers: Marker[], cityId: number | null): Label[] {
  const { clientWidth, clientHeight } = map.getContainer()
  const placed = markers.map((m) => ({ m, r: radius(m.artists) + 3, ...map.project([m.lon, m.lat]) }))
  const circles = placed.map((p): Box => [p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r])
  const taken: Box[] = []
  const out: Label[] = []
  const selected = placed.findIndex((p) => p.m.city && p.m.city.id === cityId)
  const order = placed.map((_, i) => i)
  if (selected > 0) order.unshift(...order.splice(selected, 1))

  for (const i of order) {
    const { m, r, x, y } = placed[i]
    const halfWidth = m.label.length * 3.6 + 8
    for (const dy of [-r - 8, r + 8]) {
      const box: Box = [x - halfWidth, y + dy - 10, x + halfWidth, y + dy + 10]
      if (box[2] < 0 || box[0] > clientWidth || box[3] < 0 || box[1] > clientHeight) continue
      if (taken.some((b) => overlaps(box, b))) continue
      if (circles.some((c, j) => j !== i && overlaps(box, c))) continue
      taken.push(box)
      out.push({ marker: m, dy })
      break
    }
  }
  return out
}

function DeckOverlay(props: MapboxOverlayProps) {
  const overlay = useControl<MapboxOverlay>(() => new MapboxOverlay(props))
  overlay.setProps(props)
  return null
}

const FONT = 'Inter, system-ui, "Segoe UI", sans-serif'

export default function MapView() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const cityId = useMapStore((s) => s.cityId)
  const flyTo = useMapStore((s) => s.flyTo)
  const selectCity = useMapStore((s) => s.selectCity)
  const openCluster = useMapStore((s) => s.openCluster)
  const tour = useTourStore((s) => s.active)
  const stops = useTourStore((s) => s.stops)
  const toggleStop = useTourStore((s) => s.toggle)

  const theme = useTheme()
  const palette = MAP_THEMES[theme]
  const { data: source, isError: basemapFailed } = useBasemapSource()
  const basemap = useMemo(() => source && restyle(source.style, source.outline, theme), [source, theme])
  const { data: countries } = useCountries()
  const { data: genres } = useGenres(country)
  const { data: cities = [] } = useCities(country, genre)

  // The map instance, once its style has loaded.
  const [map, setMap] = useState<MapLibreMap | null>(null)
  // Clusters and labels depend on the camera, so they are worked out again when it stops.
  const [, cameraStopped] = useReducer((n: number) => n + 1, 0)

  const colors = useMemo(() => {
    const map: Record<string, RGB> = {}
    for (const g of genres ?? []) map[g.slug] = hexToRgb(g.color)
    return map
  }, [genres])

  // Move the camera to the chosen country.
  const target = countries?.find((c) => c.code === country)
  const firstMove = useRef(true)
  useEffect(() => {
    if (!map || !target) return
    const padding = panelPadding(useMapStore.getState().cityId !== null || useTourStore.getState().active)
    const visible = window.innerWidth - padding.left - padding.right
    const view = {
      center: [target.lon, target.lat] as [number, number],
      // Country zoom levels are tuned for 1100 px of visible map.
      zoom: target.zoom + Math.max(-1.5, Math.min(1, Math.log2(visible / 1100))),
      padding,
    }
    if (firstMove.current) {
      firstMove.current = false
      map.jumpTo(view)
    } else {
      map.flyTo({ ...view, duration: 1800 })
    }
  }, [map, target])

  useEffect(() => {
    if (!map || !flyTo) return
    map.flyTo({
      center: [flyTo.lon, flyTo.lat],
      zoom: Math.max(map.getZoom(), flyTo.zoom),
      padding: panelPadding(true),
      duration: 1500,
    })
  }, [map, flyTo])

  // Nearby cities merge into one circle; zooming in splits it apart.
  const index = useMemo(() => buildIndex(cities), [cities])
  const zoomLevel = map ? Math.floor(map.getZoom()) : Math.floor(RUSSIA.zoom)
  const markers = useMemo(() => markersAt(index, zoomLevel), [index, zoomLevel])
  const labelled = map ? fitLabels(map, markers, cityId) : []

  const fallback: RGB = [100, 116, 139]
  const colorOf = (m: Marker) => colors[m.genre] ?? fallback
  const isSelected = (m: Marker) => m.city !== undefined && m.city.id === cityId

  // The route is drawn from the stops themselves, not from the circles, so a
  // stop stays in its place while its city is merged into a cluster.
  // In tour mode the big cities the map does not show (no artists at all, or
  // none for the chosen genre or year) appear as hollow dots, so a route can
  // go through them too.
  const { data: places = [] } = usePlaces(country, tour)
  const extraPlaces = useMemo(() => {
    if (!tour) return []
    const shown = new Set(cities.map((c) => c.id))
    return places.filter((p) => !shown.has(p.id))
  }, [tour, places, cities])

  const tourStops: TourStop[] = tour ? stops.map((city, i) => ({ city, order: i + 1 })) : []
  const tourLegs: TourLeg[] = tourStops.slice(1).map((stop, i) => ({ from: tourStops[i].city, to: stop.city }))

  /**
   * A city opens its panel, or in tour mode joins or leaves the route;
   * a cluster zooms in and lists its cities in the panel.
   */
  const openMarker = (m: Marker) => {
    if (m.city) {
      if (tour) toggleStop(m.city)
      else selectCity(m.city.id)
    } else if (m.clusterId !== undefined && map) {
      const inside = index.getLeaves(m.clusterId, Infinity).map((f) => f.properties)
      openCluster(inside.sort((a, b) => b.artist_count - a.artist_count))
      map.easeTo({
        padding: panelPadding(true),
        center: [m.lon, m.lat],
        zoom: Math.min(index.getClusterExpansionZoom(m.clusterId) + 0.3, 12),
        duration: 700,
      })
    }
  }

  const layers = [
    // With a genre chosen, a soft glow makes its strongest places stand out.
    genre !== null &&
      new ScatterplotLayer<Marker>({
        id: 'glow',
        data: markers,
        radiusUnits: 'pixels',
        getPosition: (m) => [m.lon, m.lat],
        getRadius: (m) => radius(m.artists) * 2.2 + 8,
        // One chosen genre glows in its own colour; several share the accent.
        getFillColor: [...(colors[genre] ?? palette.tour), palette.glow],
        updateTriggers: { getFillColor: [colors, genre, theme] },
      }),
    // A translucent ring marks a circle that holds several cities.
    new ScatterplotLayer<Marker>({
      id: 'cluster-rings',
      data: markers.filter((m) => m.clusterId !== undefined),
      radiusUnits: 'pixels',
      getPosition: (m) => [m.lon, m.lat],
      getRadius: (m) => radius(m.artists) + 6,
      getFillColor: (m) => [...colorOf(m), 70],
      updateTriggers: { getFillColor: [colors] },
    }),
    // The tour route, under the circles so it does not cross out their numbers.
    // Seen from straight above a raised arc is a straight line, so the legs
    // follow the great circle instead: the same path their length is measured by.
    new ArcLayer<TourLeg>({
      id: 'tour-route',
      data: tourLegs,
      greatCircle: true,
      getHeight: 0,
      numSegments: 60,
      getSourcePosition: (l) => [l.from.lon, l.from.lat],
      getTargetPosition: (l) => [l.to.lon, l.to.lat],
      getSourceColor: [...palette.tour, 235],
      getTargetColor: [...palette.tour, 235],
      getWidth: 3,
      updateTriggers: { getSourceColor: [theme], getTargetColor: [theme] },
    }),
    new ScatterplotLayer<City>({
      id: 'tour-places',
      data: extraPlaces,
      pickable: true,
      radiusUnits: 'pixels',
      lineWidthUnits: 'pixels',
      stroked: true,
      getPosition: (c) => [c.lon, c.lat],
      getRadius: 4.5,
      // Nearly empty inside: it reads as "a place, but nothing known here".
      getFillColor: [...palette.label, 30],
      getLineColor: [...palette.label, 170],
      getLineWidth: 1.5,
      updateTriggers: { getFillColor: [theme], getLineColor: [theme] },
      onClick: ({ object }) => object && toggleStop(object),
    }),
    new ScatterplotLayer<Marker>({
      id: 'markers',
      data: markers,
      pickable: true,
      radiusUnits: 'pixels',
      lineWidthUnits: 'pixels',
      stroked: true,
      getPosition: (m) => [m.lon, m.lat],
      getRadius: (m) => radius(m.artists),
      getFillColor: (m) => [...colorOf(m), 235],
      getLineColor: (m) => [...(isSelected(m) ? palette.selectedOutline : palette.markerOutline), 255],
      getLineWidth: (m) => (isSelected(m) ? 3 : 1.5),
      updateTriggers: {
        getFillColor: [colors],
        getLineColor: [cityId, theme],
        getLineWidth: [cityId],
      },
      onClick: ({ object }) => object && openMarker(object),
    }),
    // The number of artists, inside every circle big enough to hold it.
    new TextLayer<Marker>({
      id: 'counts',
      data: markers.filter((m) => radius(m.artists) >= 10),
      getPosition: (m) => [m.lon, m.lat],
      getText: (m) => String(m.artists),
      getSize: (m) => (radius(m.artists) >= 20 ? 14 : 11),
      getColor: (m) => [...textOn(colorOf(m)), 255],
      fontFamily: FONT,
      fontWeight: 700,
      characterSet: '0123456789',
      updateTriggers: { getColor: [colors] },
    }),
    new TextLayer<Label>({
      id: 'labels',
      data: labelled,
      getPosition: (l) => [l.marker.lon, l.marker.lat],
      getText: (l) => l.marker.label,
      getSize: 12,
      getColor: [...palette.label, 255],
      getPixelOffset: (l) => [0, l.dy],
      fontFamily: FONT,
      fontWeight: 600,
      characterSet: 'auto',
      background: true,
      getBackgroundColor: palette.labelBackground,
      backgroundPadding: [5, 2],
      // A label is as good a target as its circle.
      pickable: true,
      onClick: ({ object }) => object && openMarker(object.marker),
    }),
    // The stops of the tour go on top of everything, at the city itself.
    new ScatterplotLayer<TourStop>({
      id: 'tour-stops',
      data: tourStops,
      pickable: true,
      radiusUnits: 'pixels',
      lineWidthUnits: 'pixels',
      stroked: true,
      getPosition: (s) => [s.city.lon, s.city.lat],
      getRadius: 11,
      getFillColor: [...palette.tour, 255],
      getLineColor: [...palette.tourOutline, 255],
      getLineWidth: 2,
      updateTriggers: { getFillColor: [theme], getLineColor: [theme] },
      // Works at any zoom, also when the city itself is inside a cluster.
      onClick: ({ object }) => object && toggleStop(object.city),
    }),
    new TextLayer<TourStop>({
      id: 'tour-order',
      data: tourStops,
      getPosition: (s) => [s.city.lon, s.city.lat],
      getText: (s) => String(s.order),
      getSize: 12,
      getColor: [...palette.tourText, 255],
      fontFamily: FONT,
      fontWeight: 700,
      characterSet: '0123456789',
      updateTriggers: { getColor: [theme] },
    }),
  ]

  if (basemapFailed) {
    return <p className="p-6 text-sm text-danger">Не удалось загрузить карту. Проверьте соединение и обновите страницу.</p>
  }
  if (!basemap) return null

  return (
    <Map
      initialViewState={RUSSIA}
      mapStyle={basemap}
      maxBounds={RUSSIA_BOUNDS}
      maxZoom={12}
      dragRotate={false}
      attributionControl={{ compact: true }}
      onMoveEnd={cameraStopped}
      onLoad={(e) => {
        // The map data is OpenStreetMap's and the tiles are CARTO's; both
        // licences require the credit to stay. It starts folded into its
        // small "i" button, which opens it, instead of lying open.
        const credit = e.target.getContainer().querySelector('.maplibregl-ctrl-attrib')
        credit?.classList.remove('maplibregl-compact-show')
        credit?.removeAttribute('open')
        setMap(e.target)
      }}
    >
      <DeckOverlay
        layers={layers}
        // A click or hover counts within this many pixels of a circle, so small ones are easy to hit.
        pickingRadius={14}
        getTooltip={({ object: picked }: { object?: Marker | Label | TourStop | City }) => {
          if (!picked) return null
          const style = {
            background: 'var(--surface-solid)',
            color: 'var(--ink)',
            boxShadow: 'var(--shadow-panel)',
            borderRadius: '6px',
            padding: '4px 8px',
            fontSize: '12px',
          }
          if ('order' in picked) {
            return { text: `${picked.order}. ${picked.city.name}\nНажмите, чтобы убрать из маршрута`, style }
          }
          if ('artist_count' in picked) {
            const why = picked.artist_count === 0 ? 'Музыкантов в базе нет' : 'Нет артистов под выбранный фильтр'
            return { text: `${picked.name}\n${why} · нажмите, чтобы добавить в маршрут`, style }
          }
          const object = 'marker' in picked ? picked.marker : picked
          const artists = `${object.artists} ${plural(object.artists, 'артист', 'артиста', 'артистов')}`
          return {
            text: object.city
              ? `${object.city.name} · ${artists}${tour ? '\nНажмите, чтобы добавить в маршрут' : ''}`
              : `${object.cities} ${plural(object.cities, 'город', 'города', 'городов')} · ${artists}\nНажмите, чтобы увидеть список`,
            style,
          }
        }}
        getCursor={({ isHovering }: { isHovering: boolean }) => (isHovering ? 'pointer' : 'grab')}
      />
    </Map>
  )
}
