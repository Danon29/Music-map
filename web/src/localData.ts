import type { Artist, City, CityGenres, CityVenues, Country, Genre, SearchHit, Venue, Years } from './api'

// The API, answered in the browser from the data files the site ships with
// (written by `go run ./cmd/export`). It is used when no server answers.
// Every function here mirrors a query in api/internal/store/store.go and must
// give the same result for the same question: the two are one contract.

type RawGenre = { slug: string; name: string; color: string }
type RawCity = {
  id: number
  country: string
  name: string
  lat: number
  lon: number
  population: number | null
  venues_loaded: boolean
}
type RawArtist = Artist & { city_id: number; popularity: number }
type Raw = { countries: Country[]; genres: RawGenre[]; cities: RawCity[]; artists: RawArtist[] }

/** A city counts as a tour stop on its size alone from this many residents. */
const MIN_PLACE_POPULATION = 100_000

type Index = {
  raw: Raw
  cityById: Map<number, RawCity>
  /**
   * The place of each city in the file, which lists them by name as the
   * database sorts names. Ties are broken by it, so lists come out in the
   * same order the server gives.
   */
  cityRank: Map<number, number>
  /** Artists per city, most popular first (the file is already in that order). */
  byCity: Map<number, RawArtist[]>
  /** The place of each genre in the display order. */
  genreOrder: Map<string, number>
}

const dataUrl = (file: string) => `${import.meta.env.BASE_URL}data/${file}`

let indexPromise: Promise<Index> | null = null
function load(): Promise<Index> {
  indexPromise ??= fetch(dataUrl('map.json')).then(async (res) => {
    if (!res.ok) throw new Error(`Данные карты не загрузились: ${res.status}`)
    const raw: Raw = await res.json()
    const byCity = new Map<number, RawArtist[]>()
    for (const a of raw.artists) {
      const list = byCity.get(a.city_id)
      if (list) list.push(a)
      else byCity.set(a.city_id, [a])
    }
    return {
      raw,
      cityById: new Map(raw.cities.map((c) => [c.id, c])),
      cityRank: new Map(raw.cities.map((c, i) => [c.id, i])),
      byCity,
      genreOrder: new Map(raw.genres.map((g, i) => [g.slug, i])),
    }
  })
  return indexPromise
}

let venuesPromise: Promise<Record<string, Venue[]>> | null = null
function loadVenues() {
  venuesPromise ??= fetch(dataUrl('venues.json')).then((res) => {
    if (!res.ok) throw new Error(`Площадки не загрузились: ${res.status}`)
    return res.json()
  })
  return venuesPromise
}

/** The genre filter as a set; null when it is off. Several genres mean "any of them". */
function genreSet(filter: string | undefined): Set<string> | null {
  const slugs = (filter ?? '').split(',').filter(Boolean)
  return slugs.length > 0 ? new Set(slugs) : null
}

/** The time machine's cut: only artists known to have started by that year. */
const startedBy = (a: RawArtist, year: number | null) => year === null || (a.year != null && a.year <= year)
const plays = (a: RawArtist, genres: Set<string> | null) => genres === null || a.genres.some((g) => genres.has(g))

/** The artist as the API sends it, without the fields only this file needs. */
function publicArtist(raw: RawArtist): Artist {
  const { city_id: _city, popularity: _popularity, ...artist } = raw
  return artist
}

function artistsOf(ix: Index, country: string): RawArtist[] {
  return ix.raw.artists.filter((a) => ix.cityById.get(a.city_id)?.country === country)
}

function cities(ix: Index, country: string, genre: string | undefined, year: number | null): City[] {
  const chosen = genreSet(genre)
  const out: City[] = []
  for (const [cityId, artists] of ix.byCity) {
    const city = ix.cityById.get(cityId)
    if (!city || city.country !== country) continue
    const matching = artists.filter((a) => startedBy(a, year) && plays(a, chosen))
    if (matching.length === 0) continue
    // The colour of the city: its commonest genre, among the chosen ones when
    // a filter is on. "Другое" only wins when nothing else is there.
    const tally = new Map<string, number>()
    for (const a of matching) {
      for (const g of a.genres) if (chosen === null || chosen.has(g)) tally.set(g, (tally.get(g) ?? 0) + 1)
    }
    const top = [...tally.entries()].sort(
      (a, b) =>
        Number(a[0] === 'other') - Number(b[0] === 'other') ||
        b[1] - a[1] ||
        (ix.genreOrder.get(a[0]) ?? 0) - (ix.genreOrder.get(b[0]) ?? 0),
    )[0]
    out.push({
      id: city.id,
      name: city.name,
      lat: city.lat,
      lon: city.lon,
      artist_count: matching.length,
      top_genre: top?.[0] ?? 'other',
      population: city.population,
    })
  }
  const rank = (c: City) => ix.cityRank.get(c.id) ?? 0
  return out.sort((a, b) => b.artist_count - a.artist_count || rank(a) - rank(b))
}

function genres(ix: Index, country: string, year: number | null): Genre[] {
  const counts = new Map<string, number>()
  for (const a of artistsOf(ix, country)) {
    if (!startedBy(a, year)) continue
    for (const g of a.genres) counts.set(g, (counts.get(g) ?? 0) + 1)
  }
  return ix.raw.genres.map((g) => ({ ...g, count: counts.get(g.slug) ?? 0 }))
}

function cityArtists(ix: Index, cityId: number, genre: string | undefined, year: number | null): Artist[] {
  const chosen = genreSet(genre)
  return (ix.byCity.get(cityId) ?? []).filter((a) => startedBy(a, year) && plays(a, chosen)).map(publicArtist)
}

function cityGenres(ix: Index, cityId: number, year: number | null): CityGenres {
  const city = ix.cityById.get(cityId)
  const local = (ix.byCity.get(cityId) ?? []).filter((a) => startedBy(a, year))
  if (!city || local.length === 0) return { artists: 0, genres: [] }
  const national = artistsOf(ix, city.country).filter((a) => startedBy(a, year))
  const count = (list: RawArtist[], slug: string) => list.filter((a) => a.genres.includes(slug)).length
  const rows = ix.raw.genres
    .map((g) => ({
      ...g,
      count: count(local, g.slug),
      share: count(local, g.slug) / local.length,
      country_share: national.length > 0 ? count(national, g.slug) / national.length : 0,
    }))
    .filter((g) => g.count > 0)
  // The genre list is already in display order, and the sort is stable.
  rows.sort((a, b) => b.count - a.count)
  return { artists: local.length, genres: rows }
}

function years(ix: Index, country: string, genre: string | undefined): Years {
  const chosen = genreSet(genre)
  const list = artistsOf(ix, country).filter((a) => plays(a, chosen))
  const known = list.flatMap((a) => (a.year != null ? [a.year] : []))
  return {
    min: known.length > 0 ? Math.min(...known) : null,
    max: known.length > 0 ? Math.max(...known) : null,
    known: known.length,
    unknown: list.length - known.length,
  }
}

function places(ix: Index, country: string): City[] {
  return ix.raw.cities
    .filter((c) => c.country === country && (c.population ?? 0) >= MIN_PLACE_POPULATION)
    .map((c) => ({
      id: c.id,
      name: c.name,
      lat: c.lat,
      lon: c.lon,
      artist_count: ix.byCity.get(c.id)?.length ?? 0,
      top_genre: '',
      population: c.population,
    }))
    .sort((a, b) => (b.population ?? 0) - (a.population ?? 0) || (ix.cityRank.get(a.id) ?? 0) - (ix.cityRank.get(b.id) ?? 0))
}

function search(ix: Index, country: string, q: string): SearchHit[] {
  const needle = q.trim().toLowerCase()
  if ([...needle].length < 2) return []
  return (
    artistsOf(ix, country)
      .filter((a) => a.name.toLowerCase().includes(needle))
      // A name that starts with the text comes before one that only contains
      // it. The file is already by popularity, and the sort keeps that order.
      .sort(
        (a, b) => Number(b.name.toLowerCase().startsWith(needle)) - Number(a.name.toLowerCase().startsWith(needle)),
      )
      .slice(0, 20)
      .flatMap((a) => {
        const city = ix.cityById.get(a.city_id)
        return city ? [{ ...publicArtist(a), city_id: city.id, city_name: city.name, lat: city.lat, lon: city.lon }] : []
      })
  )
}

async function venues(ix: Index, cityId: number): Promise<CityVenues> {
  const city = ix.cityById.get(cityId)
  if (!city?.venues_loaded) return { loaded: false, venues: [] }
  const all = await loadVenues()
  return { loaded: true, venues: all[String(cityId)] ?? [] }
}

/**
 * Answers an API path from the shipped data. The path and the parameters are
 * the ones `get()` in api.ts would have sent to the server.
 */
export async function localGet<T>(path: string, params: Record<string, string | null | undefined>): Promise<T> {
  const ix = await load()
  const country = (params.country || 'RU').toUpperCase()
  const year = params.year ? Number(params.year) : null
  const genre = params.genre ?? undefined
  const city = /^\/cities\/(\d+)\/(artists|genres|venues)$/.exec(path)

  let result: unknown
  if (city) {
    const id = Number(city[1])
    if (city[2] === 'artists') result = cityArtists(ix, id, genre, year)
    else if (city[2] === 'genres') result = cityGenres(ix, id, year)
    else result = await venues(ix, id)
  } else if (path === '/countries') result = ix.raw.countries
  else if (path === '/genres') result = genres(ix, country, year)
  else if (path === '/cities') result = cities(ix, country, genre, year)
  else if (path === '/places') result = places(ix, country)
  else if (path === '/years') result = years(ix, country, genre)
  else if (path === '/artists') result = search(ix, country, params.q ?? '')
  else throw new Error(`Нет данных для ${path}`)
  return result as T
}
