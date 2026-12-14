import type { City } from '../api'

/**
 * Smaller places are left out of the per-capita ranking: with few residents
 * one famous native gives a village a rate no real music scene can match.
 */
export const MIN_POPULATION = 100_000
/**
 * Fewer artists than this is too small a sample: one band more or less would
 * move the city across half the list. Counted within the current genre filter.
 */
export const MIN_ARTISTS = 5

const PER = 100_000

export type RankedCity = {
  city: City
  /** Artists per 100 000 residents. */
  rate: number
}

/**
 * Cities by artists per 100 000 residents, highest first. A city whose
 * population is unknown is not ranked at all: the field is missing until the
 * server has the data, so anything but a positive finite number means unknown.
 */
export function rankPerCapita(cities: readonly City[]): RankedCity[] {
  const ranked: RankedCity[] = []
  for (const city of cities) {
    const population: unknown = city.population
    if (typeof population !== 'number' || !Number.isFinite(population)) continue
    if (population < MIN_POPULATION || city.artist_count < MIN_ARTISTS) continue
    ranked.push({ city, rate: (city.artist_count / population) * PER })
  }
  return ranked.sort(
    (a, b) =>
      b.rate - a.rate ||
      b.city.artist_count - a.city.artist_count ||
      a.city.name.localeCompare(b.city.name, 'ru'),
  )
}

/** "4,2": one decimal place with the Russian comma. */
export function formatRate(rate: number) {
  return rate.toFixed(1).replace('.', ',')
}
