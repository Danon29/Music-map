import type { Genre } from './api'

// The genre filter holds several genres at once. It stays one string, the
// slugs joined with commas ("rock,metal"), because that is also how it
// travels: in the address bar and to the API. An artist matches the filter
// when it plays any of the chosen genres.

/** The chosen slugs; none when the filter is off. */
export function chosenGenres(filter: string | null): string[] {
  return filter ? filter.split(',').filter(Boolean) : []
}

/**
 * The filter with a genre added, or removed if it was there. The slugs keep
 * the order of the genre list, so the same choice always gives the same
 * string (and the same cached requests). Returns null when nothing is left.
 */
export function toggleGenre(filter: string | null, slug: string, all: Genre[]): string | null {
  const chosen = new Set(chosenGenres(filter))
  if (!chosen.delete(slug)) chosen.add(slug)
  const ordered = all.map((g) => g.slug).filter((s) => chosen.has(s))
  // A slug the list does not know (an old link) is kept at the end rather than lost.
  for (const s of chosen) if (!ordered.includes(s)) ordered.push(s)
  return ordered.length > 0 ? ordered.join(',') : null
}

/**
 * The filter as one "genre" to show: the genre itself when one is chosen;
 * for several, their names in a row and the accent colour, since no single
 * genre colour would be right. Undefined when the filter is off.
 */
export function activeGenre(all: Genre[], filter: string | null): Genre | undefined {
  const chosen = chosenGenres(filter)
    .map((slug) => all.find((g) => g.slug === slug))
    .filter((g): g is Genre => g !== undefined)
  if (chosen.length === 0) return undefined
  if (chosen.length === 1) return chosen[0]
  return {
    slug: chosen.map((g) => g.slug).join(','),
    name: chosen.map((g) => g.name).join(', '),
    color: 'var(--accent)',
    count: 0,
  }
}
