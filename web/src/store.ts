import { create } from 'zustand'
import type { Artist, City } from './api'

type FlyTo = { lon: number; lat: number; zoom: number }

type MapState = {
  country: string
  genre: string | null
  /**
   * The year of the time machine: only artists who had started by then are
   * shown. Null means it is off and everyone is shown.
   */
  year: number | null
  cityId: number | null
  /** An artist picked in the search, shown first in the city panel. */
  pinned: Artist | null
  /** The cities of the cluster clicked last, shown as a list to pick from. */
  cluster: { cities: City[] } | null
  /** A camera move requested from outside the map. */
  flyTo: FlyTo | null
  /**
   * The artist whose page is open in the city window. Tied to the city, so
   * another city starts from its list. Kept here, not in the panel, so the
   * page can be opened from outside it.
   */
  openedArtist: { cityId: number; artist: Artist } | null

  openArtist: (cityId: number, artist: Artist) => void
  closeArtist: () => void
  setGenre: (slug: string | null) => void
  setYear: (year: number | null) => void
  /** Opens a city; null goes back to the cluster list if there is one. */
  selectCity: (id: number | null, opts?: { flyTo?: FlyTo; pinned?: Artist }) => void
  openCluster: (cities: City[]) => void
  /** Closes the right-hand window whatever it shows. */
  closePanel: () => void
}

const params = new URLSearchParams(window.location.search)
const cityParam = Number(params.get('city'))
// Number('') is 0, so a missing or empty parameter must not be read as year 0.
const yearParam = params.get('year') ? Number(params.get('year')) : NaN

export const useMapStore = create<MapState>((set) => ({
  // Only Russia is shown for now; the API and the data model support other countries.
  country: 'RU',
  genre: params.get('genre'),
  // Any integer is taken here; the time machine brings it into the range the data covers.
  year: Number.isInteger(yearParam) ? yearParam : null,
  cityId: Number.isInteger(cityParam) && cityParam > 0 ? cityParam : null,
  pinned: null,
  cluster: null,
  flyTo: null,
  openedArtist: null,

  openArtist: (cityId, artist) => set({ openedArtist: { cityId, artist } }),
  closeArtist: () => set({ openedArtist: null }),
  // Counts in a cluster list belong to the old genre, so the list is dropped.
  setGenre: (genre) => set({ genre, cluster: null }),
  // The same for the year: the list was counted for another one.
  setYear: (year) => set((s) => (s.year === year ? s : { year, cluster: null })),
  selectCity: (cityId, opts) =>
    set((s) => ({
      cityId,
      pinned: opts?.pinned ?? null,
      flyTo: opts?.flyTo ?? null,
      // The list stays for the way back, unless the city is not from it.
      cluster: cityId === null || s.cluster?.cities.some((c) => c.id === cityId) ? s.cluster : null,
    })),
  openCluster: (cities) => set({ cluster: { cities }, cityId: null, pinned: null }),
  closePanel: () => set({ cityId: null, cluster: null, pinned: null, openedArtist: null }),
}))

// Keep genre, year and city in the address bar so a view can be shared.
useMapStore.subscribe((state, prev) => {
  if (state.genre === prev.genre && state.cityId === prev.cityId && state.year === prev.year) return
  const next = new URLSearchParams()
  if (state.genre) next.set('genre', state.genre)
  if (state.year !== null) next.set('year', String(state.year))
  if (state.cityId !== null) next.set('city', String(state.cityId))
  const qs = next.toString()
  try {
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname)
  } catch {
    // Safari refuses more than 100 address changes in 30 seconds, which a
    // playing time machine can reach. The address then lags behind until the
    // next change; the view itself is not affected.
  }
})
