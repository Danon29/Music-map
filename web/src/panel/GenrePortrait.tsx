import { useCityGenres, type CityGenre } from '../api'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { chosenGenres, toggleGenre } from '../genres'

/** Below this many artists a city is too small a sample to compare with the country. */
const MIN_ARTISTS = 8
/** A genre with fewer artists in the city is not compared: one band would swing the ratio. */
const MIN_GENRE_ARTISTS = 3
/** How many times more common than in the country a genre must be to be worth a sentence. */
const MIN_RATIO = 1.3
const LEGEND_SIZE = 4

/** "в 1,8 раза", "в 2 раза", "в 5 раз": one decimal place with the Russian comma. */
function times(ratio: number) {
  const rounded = Math.round(ratio * 10) / 10
  if (Number.isInteger(rounded)) return `в ${rounded} ${plural(rounded, 'раз', 'раза', 'раз')}`
  // A fraction always takes "раза".
  return `в ${rounded.toFixed(1).replace('.', ',')} раза`
}

/**
 * What stands out against the country, or null if nothing does. The genre
 * name comes from the API in the nominative case and is quoted as a subject,
 * so it never has to be declined.
 */
function standout(artists: number, genres: CityGenre[]) {
  if (artists < MIN_ARTISTS) return null
  const top = genres
    .filter((g) => g.slug !== 'other' && g.count >= MIN_GENRE_ARTISTS && g.country_share > 0)
    .map((g) => ({ name: g.name, ratio: g.share / g.country_share }))
    .filter((g) => g.ratio >= MIN_RATIO)
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 2)
  if (top.length === 0) return null
  const [first, second] = top
  const head = `«${first.name}» встречается здесь ${times(first.ratio)} чаще, чем в среднем по стране`
  return second ? `${head}, «${second.name}» — ${times(second.ratio)}.` : `${head}.`
}

/**
 * The genres of a city as one split bar, with a note on how the city differs
 * from the country. Shows all genres of the city whatever the genre filter is:
 * the bar is also the way to set that filter.
 */
export default function GenrePortrait({ cityId }: { cityId: number }) {
  const genre = useMapStore((s) => s.genre)
  const setGenre = useMapStore((s) => s.setGenre)
  const { data } = useCityGenres(cityId)

  // Nothing while loading or on error: the artist list below is the main
  // content and reports its own errors.
  if (!data || data.artists === 0 || data.genres.length === 0) return null

  const note = standout(data.artists, data.genres)
  const legend = data.genres.slice(0, LEGEND_SIZE)
  const rest = data.genres.length - legend.length
  const chosen = chosenGenres(genre)
  const filtered = data.genres.some((g) => chosen.includes(g.slug))

  return (
    <section aria-label="Жанры города" className="flex flex-col gap-1.5 border-b border-line px-3 py-2.5">
      {/* The outline and the 1px gaps in the surface colour keep pale genre colours visible on a white panel. */}
      <div className="flex h-2.5 gap-px overflow-hidden rounded-full bg-surface-solid ring-1 ring-line-strong">
        {data.genres.map((g) => (
          <button
            key={g.slug}
            onClick={() => setGenre(toggleGenre(genre, g.slug, data.genres))}
            aria-pressed={chosen.includes(g.slug)}
            aria-label={`${g.name}: ${g.count}`}
            title={`${g.name}: ${g.count}`}
            // A genre with one artist next to hundreds still gets a few pixels to aim at.
            className={`min-w-1 basis-0 -outline-offset-2 transition-opacity hover:opacity-100 ${
              filtered && genre !== g.slug ? 'opacity-35' : ''
            }`}
            style={{ flexGrow: g.count, background: g.color }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-ink-2">
        {legend.map((g) => (
          <li key={g.slug} className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full ring-1 ring-line-strong" style={{ background: g.color }} />
            {g.name}
            <span className="text-ink-3 tabular-nums">{g.count}</span>
          </li>
        ))}
        {rest > 0 && <li className="text-ink-3">и ещё {rest}</li>}
      </ul>
      {note && <p className="text-xs leading-snug text-ink-2">{note}</p>}
    </section>
  )
}
