import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

type RGB = [number, number, number]

/**
 * Map colours per theme. The interface takes its colours from the CSS
 * variables in index.css; the map is drawn on canvas and needs them here.
 */
export const MAP_THEMES: Record<
  Theme,
  {
    /** The country itself. */
    land: string
    /** Land outside the country: close to the sea, so the country stands out. */
    elsewhere: string
    water: string
    road: string
    building: string
    label: RGB
    labelBackground: [number, number, number, number]
    /** The thin ring around every circle. */
    markerOutline: RGB
    selectedOutline: RGB
    /** Opacity (0–255) of the glow around circles when a genre is chosen. */
    glow: number
    /** The tour route and its numbered stops: the accent colour of the interface. */
    tour: RGB
    /** The order number inside a stop. */
    tourText: RGB
    /** The ring that lifts a stop off the city circle under it. */
    tourOutline: RGB
  }
> = {
  dark: {
    land: '#303a66',
    elsewhere: '#182040',
    // Not much darker than the land: lakes should read as lakes, not as holes.
    water: '#131b3a',
    road: 'rgba(170, 185, 240, 0.12)',
    building: '#2b3458',
    label: [238, 240, 251],
    labelBackground: [11, 15, 32, 215],
    markerOutline: [11, 15, 32],
    selectedOutline: [255, 255, 255],
    glow: 34,
    // #f5b544, the same as --accent in index.css.
    tour: [245, 181, 68],
    tourText: [11, 15, 32],
    tourOutline: [11, 15, 32],
  },
  light: {
    land: '#e9dfc6',
    elsewhere: '#cfd5dc',
    water: '#a9c1d9',
    road: 'rgba(90, 78, 50, 0.22)',
    building: '#ddd2b6',
    label: [26, 33, 71],
    labelBackground: [255, 255, 255, 240],
    markerOutline: [26, 33, 71],
    selectedOutline: [26, 33, 71],
    glow: 52,
    // #a85d00, the same as --accent in index.css.
    tour: [168, 93, 0],
    tourText: [255, 255, 255],
    tourOutline: [255, 255, 255],
  },
}

const STORAGE_KEY = 'music-map-theme'
const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

/** The choice made on this page, kept here in case storage is blocked. */
let chosen: Theme | null = null

function stored(): Theme | null {
  if (chosen) return chosen
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null // storage is blocked: follow the system
  }
}

/** The user's own choice if they made one, otherwise the system setting. */
function current(): Theme {
  return stored() ?? (systemDark.matches ? 'dark' : 'light')
}

function apply() {
  document.documentElement.dataset.theme = current()
  for (const listener of listeners) listener()
}

systemDark.addEventListener('change', apply)
apply()

export function setTheme(theme: Theme) {
  chosen = theme
  try {
    localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // Storage is blocked: the choice lasts until the page is reloaded.
  }
  apply()
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
  )
}
