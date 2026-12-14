import type { City } from '../api'
import { useMapStore } from '../store'
import { useTourStore } from '../tour/tourStore'

/**
 * What an action changed in the app, kept in the message to show a
 * confirmation line. Only the fields that were really applied are set.
 */
export type AppliedAction =
  | {
      kind: 'view'
      /** The genre slug; '' when the filter was cleared. */
      genre?: string
      /** 0 when the time machine was turned off. */
      year?: number
      /** The name of the opened city. */
      city?: string
    }
  | { kind: 'tour'; count: number; /** The agent also set the concert dates. */ dated: boolean }

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isId = (x: unknown): x is number => Number.isInteger(x) && (x as number) > 0

/** A city for the route. The stream is outside data, so every field the app relies on is checked. */
function toCity(raw: unknown): City | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Record<string, unknown>
  if (!isId(c.id) || typeof c.name !== 'string' || !isNumber(c.lat) || !isNumber(c.lon)) return null
  return {
    id: c.id,
    name: c.name,
    lat: c.lat,
    lon: c.lon,
    artist_count: isNumber(c.artist_count) ? c.artist_count : 0,
    top_genre: typeof c.top_genre === 'string' ? c.top_genre : '',
    population: isNumber(c.population) ? c.population : null,
  }
}

/**
 * Applies one action of the agent to the map or the tour. Returns what was
 * applied, or null when the action is unknown or changes nothing.
 */
export function applyAction(raw: unknown): AppliedAction | null {
  if (!raw || typeof raw !== 'object') return null
  const a = raw as Record<string, unknown>
  const map = useMapStore.getState()

  if (a.kind === 'view') {
    const applied: AppliedAction = { kind: 'view' }
    if (typeof a.genre === 'string') {
      map.setGenre(a.genre || null)
      applied.genre = a.genre
    }
    if (Number.isInteger(a.year)) {
      const year = a.year as number
      map.setYear(year === 0 ? null : year)
      applied.year = year
    }
    if (a.city && typeof a.city === 'object') {
      const c = a.city as Record<string, unknown>
      if (isId(c.id) && isNumber(c.lat) && isNumber(c.lon)) {
        // Opening a city also leaves tour mode: tourStore watches for it.
        map.selectCity(c.id, { flyTo: { lon: c.lon, lat: c.lat, zoom: 6 } })
        applied.city = typeof c.name === 'string' ? c.name : ''
      }
    }
    return applied.genre === undefined && applied.year === undefined && applied.city === undefined ? null : applied
  }

  if (a.kind === 'tour') {
    if (!Array.isArray(a.cities)) return null
    const seen = new Set<number>()
    // A city twice in the route would break the list of stops, which is keyed by city.
    const cities = a.cities.flatMap((raw) => {
      const city = toCity(raw)
      if (!city || seen.has(city.id)) return []
      seen.add(city.id)
      return [city]
    })
    // An empty route would only erase the one the user has.
    if (cities.length === 0) return null
    if (typeof a.genre === 'string') map.setGenre(a.genre || null)
    const tour = useTourStore.getState()
    tour.setStops(cities)
    if (typeof a.title === 'string' && a.title) tour.setTitle(a.title)
    // A schedule comes as one date per city of the action, in the same order.
    // Cities dropped above shift nothing: dates are matched by city id.
    let dated = false
    const dates: unknown[] = Array.isArray(a.dates) ? a.dates : []
    if (dates.length === a.cities.length) {
      a.cities.forEach((raw, i) => {
        const id = (raw as { id?: unknown } | null)?.id
        const date = dates[i]
        if (isId(id) && seen.has(id) && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
          tour.setPlan(id, { date })
          dated = true
        }
      })
    }
    // Also closes the city window, which shares its place with the route.
    tour.setActive(true)
    return { kind: 'tour', count: cities.length, dated }
  }

  return null
}
