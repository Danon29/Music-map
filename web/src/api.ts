import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
// The store imports only types from this file, so the two modules do not depend on each other at run time.
import { apiUrl, hasServer } from './backend'
import { localGet } from './localData'
import { useMapStore } from './store'

export type Country = { code: string; name: string; lon: number; lat: number; zoom: number }
export type Genre = { slug: string; name: string; color: string; count: number }
export type City = {
  id: number
  name: string
  lat: number
  lon: number
  artist_count: number
  top_genre: string
  /** Residents of the city; null when unknown. */
  population: number | null
}
export type Link = { kind: string; url: string }
export type Artist = {
  id: number
  name: string
  kind: 'group' | 'person'
  description: string
  image_url: string
  contact: string
  /** Empty for artists added by hand. */
  wikidata_id: string
  /** Listed as a foreign agent in Russia: shown with an asterisk and a footnote. */
  foreign_agent: boolean
  /** The footnote text to use instead of the standard one. */
  legal_note: string
  /** The artist applied to the map and is willing to open for a touring act. Absent on an old server. */
  open_to_support?: boolean
  genres: string[]
  links: Link[]
  /**
   * The year the artist started: a group's founding year, a solo artist's
   * first year of work. Null when unknown; missing from a server built
   * before the field existed, so check it for truth, not against null.
   */
  year?: number | null
}
export type SearchHit = Artist & { city_id: number; city_name: string; lat: number; lon: number }

/**
 * One read from the API. With a server it is a request; without one (a
 * static hosting, or the server being down) the same question is answered
 * in the browser from the data files the site ships with.
 */
async function get<T>(path: string, params: Record<string, string | null | undefined> = {}): Promise<T> {
  if (!(await hasServer())) return localGet<T>(path, params)
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value) query.set(key, value)
  }
  const qs = query.toString()
  let res: Response
  try {
    res = await fetch(apiUrl(`/api${path}${qs ? `?${qs}` : ''}`))
  } catch {
    // The server was there when the page loaded and is gone now: the shipped data still answers.
    return localGet<T>(path, params)
  }
  if (!res.ok) throw new Error(`Запрос ${path} не выполнен: ${res.status}`)
  return res.json()
}

export function useCountries() {
  return useQuery({ queryKey: ['countries'], queryFn: () => get<Country[]>('/countries') })
}

/**
 * The year of the time machine is read from the store inside the hooks, not
 * passed in: every list and count on the page must be cut by the same year,
 * and this way no caller can forget it.
 */
const yearParam = (year: number | null) => (year === null ? null : String(year))

export function useGenres(country: string) {
  const year = useMapStore((s) => s.year)
  return useQuery({
    queryKey: ['genres', country, year],
    queryFn: () => get<Genre[]>('/genres', { country, year: yearParam(year) }),
    // The counts of the previous year stay on screen while the next ones load,
    // so the genre list does not blink while the time machine plays.
    placeholderData: keepPreviousData,
  })
}

export function useCities(
  country: string,
  genre: string | null,
  /** allYears: ignore the time machine, for looking a city up whatever year is chosen. */
  opts: { allYears?: boolean } = {},
) {
  const storeYear = useMapStore((s) => s.year)
  const year = opts.allYears ? null : storeYear
  return useQuery({
    queryKey: ['cities', country, genre, year],
    queryFn: () => get<City[]>('/cities', { country, genre, year: yearParam(year) }),
    placeholderData: keepPreviousData,
  })
}

/**
 * One definition of the city's artist query, so a fetch made outside the
 * panel lands in the same cache entry the panel reads. Outside React the
 * year is taken from the store as it is at the moment of the call.
 */
export function cityArtistsQuery(
  cityId: number | null,
  genre: string | null,
  year: number | null = useMapStore.getState().year,
) {
  return queryOptions({
    queryKey: ['city-artists', cityId, genre, year],
    queryFn: () => get<Artist[]>(`/cities/${cityId}/artists`, { genre, year: yearParam(year) }),
  })
}

export function useCityArtists(cityId: number | null, genre: string | null) {
  const year = useMapStore((s) => s.year)
  return useQuery({
    ...cityArtistsQuery(cityId, genre, year),
    enabled: cityId !== null,
    // Only another year of the same list is kept while the new one loads.
    // The list of another city or genre under this city's name would be wrong.
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey[1] === cityId && prevQuery.queryKey[2] === genre ? prev : undefined,
  })
}

export type Years = {
  /** The earliest and the latest year an artist started; null when no artist has a year. */
  min: number | null
  max: number | null
  /** Published artists with and without a known year. */
  known: number
  unknown: number
}

/**
 * The span of years the time machine can show. With a genre filter it is the
 * span of those genres alone, so the slider does not start decades before
 * their first artist.
 */
export function useYears(country: string, genre: string | null = null) {
  return useQuery({
    queryKey: ['years', country, genre],
    queryFn: () => get<Years>('/years', { country, genre }),
    // The old span stays on screen while the one for a new genre loads: the bar must not blink out.
    placeholderData: keepPreviousData,
    // The time machine is an extra: if the request fails it is simply not offered, so there is nothing to retry for.
    retry: false,
    staleTime: 5 * 60_000,
  })
}

export function useArtistSearch(country: string, q: string) {
  return useQuery({
    queryKey: ['search', country, q],
    queryFn: () => get<SearchHit[]>('/artists', { country, q }),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  })
}

export type Bio = { text: string; url: string }

/**
 * The opening paragraph of the artist's Wikipedia article, in Russian if
 * there is one, otherwise in English. Null when Wikipedia has no article.
 */
async function fetchBio(wikidataId: string): Promise<Bio | null> {
  const entity = await fetch(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${wikidataId}&props=sitelinks&sitefilter=ruwiki|enwiki&format=json&origin=*`,
  )
  if (!entity.ok) throw new Error(`Wikidata: ${entity.status}`)
  const links = (await entity.json()).entities?.[wikidataId]?.sitelinks ?? {}
  const lang = links.ruwiki ? 'ru' : links.enwiki ? 'en' : null
  if (!lang) return null
  const title: string = links[`${lang}wiki`].title
  const summary = await fetch(
    `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replaceAll(' ', '_'))}`,
  )
  if (!summary.ok) return null
  const page = await summary.json()
  if (!page.extract) return null
  return { text: page.extract, url: page.content_urls?.desktop?.page ?? `https://${lang}.wikipedia.org/wiki/${title}` }
}

export function useArtistBio(wikidataId: string) {
  return useQuery({
    queryKey: ['bio', wikidataId],
    queryFn: () => fetchBio(wikidataId),
    enabled: wikidataId !== '',
    staleTime: Infinity,
    retry: 1,
  })
}

export type CityGenre = {
  slug: string
  name: string
  color: string
  /** Published artists of the genre in the city. */
  count: number
  /** count divided by all artists of the city, 0–1. Artists can have several genres, so shares do not sum to 1. */
  share: number
  /** The same share across the whole country of the city. */
  country_share: number
}
export type CityGenres = { artists: number; genres: CityGenre[] }

export function useCityGenres(cityId: number | null) {
  const year = useMapStore((s) => s.year)
  return useQuery({
    queryKey: ['city-genres', cityId, year],
    queryFn: () => get<CityGenres>(`/cities/${cityId}/genres`, { year: yearParam(year) }),
    enabled: cityId !== null,
    // Another year of the same city stays while the new one loads; another city's portrait does not.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === cityId ? prev : undefined),
    // The block is an extra: if the request fails it is simply not shown, so there is nothing to retry for.
    retry: false,
  })
}

/**
 * The big cities of the country, including those with no artists at all.
 * `artist_count` here is the city's total, whatever genre or year is chosen.
 */
export function usePlaces(country: string, enabled = true) {
  return useQuery({
    queryKey: ['places', country],
    queryFn: () => get<City[]>('/places', { country }),
    enabled,
    staleTime: Infinity,
  })
}

/** A place to play, from OpenStreetMap. */
export type Venue = {
  id: number
  name: string
  /** The OpenStreetMap amenity, or "bar" for a place with live music. */
  kind: string
  address: string
  website: string
  phone: string
  /** Null when OpenStreetMap does not give it, which is the usual case. */
  capacity: number | null
  lat: number
  lon: number
}

/** `loaded` is false when venues were never fetched for the city: only big cities have them. */
export type CityVenues = { loaded: boolean; venues: Venue[] }

export function useCityVenues(cityId: number) {
  return useQuery({
    queryKey: ['city-venues', cityId],
    queryFn: () => get<CityVenues>(`/cities/${cityId}/venues`),
    staleTime: Infinity,
    retry: false,
  })
}
