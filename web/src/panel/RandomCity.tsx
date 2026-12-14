import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { cityArtistsQuery, useCities, type Artist, type City } from '../api'
import { useMapStore } from '../store'

/** How many of the most popular playable artists the choice is made from. */
const TOP = 5

/**
 * Weighted by the square root of the artist count: big cities come up more
 * often, but not so much more that small ones never do.
 */
function pickCity(cities: City[]): City | null {
  const weights = cities.map((c) => Math.sqrt(Math.max(c.artist_count, 0)))
  const sum = weights.reduce((a, b) => a + b, 0)
  if (sum <= 0) return null
  let roll = Math.random() * sum
  for (let i = 0; i < cities.length; i++) {
    roll -= weights[i]
    if (roll < 0) return cities[i]
  }
  // Rounding can leave the roll at zero after the last city.
  return cities[cities.length - 1]
}

/**
 * True if the artist page will have a player to show. Mirrors what the page
 * can embed: a YouTube link works only when it carries a channel id ("UC…").
 */
function hasPlayer(artist: Artist) {
  return artist.links.some(({ kind, url }) => {
    if (kind === 'yandex' || kind === 'spotify') return true
    if (kind !== 'youtube') return false
    const id = url.replace(/\/+$/, '').split('/').pop() ?? ''
    return id.startsWith('UC')
  })
}

export default function RandomCity() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const cityId = useMapStore((s) => s.cityId)
  const selectCity = useMapStore((s) => s.selectCity)
  const openArtist = useMapStore((s) => s.openArtist)

  const queryClient = useQueryClient()
  const { data: cities = [] } = useCities(country, genre)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  const candidates = cities.filter((c) => c.id !== cityId && c.artist_count > 0)

  async function go() {
    const city = pickCity(candidates)
    if (!city) return
    setFailed(false)
    setLoading(true)
    selectCity(city.id, { flyTo: { lon: city.lon, lat: city.lat, zoom: 6 } })
    try {
      const artists = await queryClient.fetchQuery(cityArtistsQuery(city.id, genre))
      // The list is sorted by popularity, so the first few are the best known.
      const playable = artists.filter(hasPlayer).slice(0, TOP)
      const artist = playable[Math.floor(Math.random() * playable.length)]
      // The visitor may have opened another city while this one was loading;
      // then the page would only surprise them later, on return to this city.
      if (artist && useMapStore.getState().cityId === city.id) openArtist(city.id, artist)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    // Pulled up against the search field: the sidebar's own gap would set it apart as a section.
    <div className="-mt-2">
      <button
        onClick={go}
        disabled={loading || candidates.length === 0}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-raised px-3 py-2 text-sm text-ink-2 transition hover:border-line-strong hover:text-ink disabled:cursor-default disabled:opacity-60 disabled:hover:border-line disabled:hover:text-ink-2"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
        </svg>
        {loading ? 'Выбираем город…' : 'Случайный город'}
      </button>
      {failed && (
        <p role="alert" className="mt-1.5 text-xs text-danger">
          Не удалось загрузить артистов этого города. Нажмите ещё раз, выберем другой.
        </p>
      )}
    </div>
  )
}
