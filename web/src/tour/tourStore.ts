import { create } from 'zustand'
import type { City } from '../api'
import { useMapStore } from '../store'

/** How far the talks with the chosen support act have got. */
export type BookingStatus = '' | 'asked' | 'agreed' | 'declined'

export const STATUS_LABELS: Record<BookingStatus, string> = {
  '': 'Не писали',
  asked: 'Написали',
  agreed: 'Согласны',
  declined: 'Отказ',
}

/** What the tour's owner writes about one stop. Everything is optional. */
export type StopPlan = {
  /** The concert day as YYYY-MM-DD, or '' when not set. */
  date: string
  venue: string
  note: string
  /** The group picked from the shortlist to open the concert. */
  groupId: number | null
  status: BookingStatus
}

export const EMPTY_PLAN: StopPlan = { date: '', venue: '', note: '', groupId: null, status: '' }

const isEmpty = (p: StopPlan) => !p.date && !p.venue && !p.note && p.groupId === null && !p.status

type TourState = {
  /** Tour mode: clicks on cities build a route instead of opening the city. */
  active: boolean
  /** The route, in the order of the concerts. */
  stops: City[]
  /** City ids from a shared link or the last visit, waiting for the list of cities to load. */
  pendingIds: number[] | null
  title: string
  /** The owner's notes per stop, by city id. Kept when a stop is moved. */
  plans: Record<number, StopPlan>

  setActive: (active: boolean) => void
  /** Adds the city to the end of the route, or removes it if it is already there. */
  toggle: (city: City) => void
  remove: (cityId: number) => void
  /** Swaps the stop with its neighbour: -1 is earlier, 1 is later. */
  move: (cityId: number, by: -1 | 1) => void
  setStops: (stops: City[]) => void
  clear: () => void
  /** Turns the ids of a shared link into cities, once the cities are known. */
  resolvePending: (cities: City[]) => void
  setTitle: (title: string) => void
  setPlan: (cityId: number, patch: Partial<StopPlan>) => void
}

// ---- What a link and the browser's storage carry ----

type Saved = { ids: number[]; title: string; plans: Record<number, StopPlan> }

const STORAGE_KEY = 'music-map-tour'

const cleanIds = (ids: unknown[]) =>
  ids.map(Number).filter((id, i, all) => Number.isInteger(id) && id > 0 && all.indexOf(id) === i)

/** Keeps only well-formed plans: a link or storage can hold anything. */
function cleanPlans(raw: unknown): Record<number, StopPlan> {
  const out: Record<number, StopPlan> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = Number(key)
    if (!Number.isInteger(id) || id <= 0 || !value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')
    const plan: StopPlan = {
      date: /^\d{4}-\d{2}-\d{2}$/.test(text(v.date, 10)) ? text(v.date, 10) : '',
      venue: text(v.venue, 120),
      note: text(v.note, 500),
      groupId: Number.isInteger(v.groupId) && (v.groupId as number) > 0 ? (v.groupId as number) : null,
      status: typeof v.status === 'string' && v.status in STATUS_LABELS ? (v.status as BookingStatus) : '',
    }
    if (!isEmpty(plan)) out[id] = plan
  }
  return out
}

/** Title and plans as one URL-safe string: base64 of UTF-8 JSON. */
export function encodePlan(title: string, plans: Record<number, StopPlan>): string {
  const filled = Object.fromEntries(Object.entries(plans).filter(([, p]) => !isEmpty(p)))
  if (!title && Object.keys(filled).length === 0) return ''
  const bytes = new TextEncoder().encode(JSON.stringify({ title, plans: filled }))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function decodePlan(encoded: string): { title: string; plans: Record<number, StopPlan> } {
  try {
    const binary = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'))
    const json = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
    const data = JSON.parse(json)
    return { title: typeof data.title === 'string' ? data.title.slice(0, 120) : '', plans: cleanPlans(data.plans) }
  } catch {
    return { title: '', plans: {} } // a damaged link still opens the route itself
  }
}

function fromStorage(): Saved | null {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (!data || !Array.isArray(data.ids)) return null
    return {
      ids: cleanIds(data.ids),
      title: typeof data.title === 'string' ? data.title.slice(0, 120) : '',
      plans: cleanPlans(data.plans),
    }
  } catch {
    return null // storage blocked or damaged: start with an empty tour
  }
}

// A shared link wins over the tour left in this browser: the visitor opened
// the link to see that tour.
const params = new URLSearchParams(window.location.search)
const linkedIds = cleanIds((params.get('tour') ?? '').split(','))
const fromLink = linkedIds.length > 0
const initial: Saved = fromLink
  ? { ids: linkedIds, ...decodePlan(params.get('plan') ?? '') }
  : (fromStorage() ?? { ids: [], title: '', plans: {} })

export const useTourStore = create<TourState>((set) => ({
  // Only a link opens tour mode by itself; a stored tour waits for the "Тур" button.
  active: fromLink,
  stops: [],
  pendingIds: initial.ids.length > 0 ? initial.ids : null,
  title: initial.title,
  plans: initial.plans,

  setActive: (active) => {
    // The city window and the tour window share one place on screen, and a
    // cluster list left open would hide the route.
    if (active) useMapStore.getState().closePanel()
    set({ active })
  },
  toggle: (city) =>
    set((s) => ({
      stops: s.stops.some((c) => c.id === city.id) ? s.stops.filter((c) => c.id !== city.id) : [...s.stops, city],
    })),
  remove: (cityId) => set((s) => ({ stops: s.stops.filter((c) => c.id !== cityId) })),
  move: (cityId, by) =>
    set((s) => {
      const from = s.stops.findIndex((c) => c.id === cityId)
      const to = from + by
      if (from < 0 || to < 0 || to >= s.stops.length) return s
      const stops = [...s.stops]
      ;[stops[from], stops[to]] = [stops[to], stops[from]]
      return { stops }
    }),
  setStops: (stops) => set({ stops, pendingIds: null }),
  clear: () => set({ stops: [], pendingIds: null, title: '', plans: {} }),
  resolvePending: (cities) =>
    set((s) => {
      if (!s.pendingIds) return s
      const byId = new Map(cities.map((c) => [c.id, c]))
      // Ids that no longer exist are dropped; the order of the link is kept.
      return { stops: s.pendingIds.flatMap((id) => byId.get(id) ?? []), pendingIds: null }
    }),
  setTitle: (title) => set({ title: title.slice(0, 120) }),
  setPlan: (cityId, patch) =>
    set((s) => ({ plans: { ...s.plans, [cityId]: { ...(s.plans[cityId] ?? EMPTY_PLAN), ...patch } } })),
}))

// The tour survives a reload: route, title and notes are written to the
// browser's storage on every change. Notes of removed stops are kept, so
// putting a city back brings its notes back.
useTourStore.subscribe((s, prev) => {
  if (s.stops === prev.stops && s.title === prev.title && s.plans === prev.plans && s.pendingIds === prev.pendingIds) return
  // Until the stored ids have become cities, the stops are empty: saving now would erase the route.
  if (s.pendingIds) return
  try {
    const saved: Saved = { ids: s.stops.map((c) => c.id), title: s.title, plans: s.plans }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
  } catch {
    // Storage blocked: the tour lives until the page is closed.
  }
})

// Opening a city from the search or from the list of top cities is a request
// to see that city, and the tour window would hide it. The route is kept and
// comes back when tour mode is turned on again.
useMapStore.subscribe((state, prev) => {
  if (state.cityId !== null && state.cityId !== prev.cityId && useTourStore.getState().active) {
    useTourStore.setState({ active: false })
  }
})
