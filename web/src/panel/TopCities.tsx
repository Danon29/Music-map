import { useState } from 'react'
import type { City, Genre } from '../api'
import { useMapStore } from '../store'
import { formatRate, MIN_ARTISTS, MIN_POPULATION, rankPerCapita } from './cityRanking'

const LIST_SIZE = 10

type Mode = 'total' | 'perCapita'

type Row = {
  city: City
  /** The length of the bar behind the row, 0–1 of the first row. */
  fraction: number
  /** Artists per 100 000 residents; only in the per-capita mode. */
  rate?: number
}

/**
 * The ten leading cities, by the number of artists or by artists per 100 000
 * residents. `cities` must come sorted by artist_count descending and already
 * narrowed to the chosen genre, as the API returns them.
 */
export default function TopCities(props: { cities: City[]; genre: Genre | undefined; isError: boolean; isPending: boolean }) {
  const { cities, genre, isError, isPending } = props
  const cityId = useMapStore((s) => s.cityId)
  const selectCity = useMapStore((s) => s.selectCity)
  // A way of looking at the list, not a place on the map: it is not worth a URL parameter.
  const [mode, setMode] = useState<Mode>('total')

  let rows: Row[]
  if (mode === 'perCapita') {
    const ranked = rankPerCapita(cities).slice(0, LIST_SIZE)
    const maxRate = ranked[0]?.rate ?? 1
    rows = ranked.map((r) => ({ city: r.city, rate: r.rate, fraction: r.rate / maxRate }))
  } else {
    const top = cities.slice(0, LIST_SIZE)
    // "|| 1" so a list of cities with no artists does not divide by zero.
    const max = top[0]?.artist_count || 1
    rows = top.map((city) => ({ city, fraction: city.artist_count / max }))
  }

  const heading =
    mode === 'perCapita'
      ? // The genre name is nominative and stays quoted as a title, so it is never declined.
        genre
        ? `«${genre.name}» на душу населения`
        : 'Самые музыкальные на душу населения'
      : genre
        ? `Где больше всего: ${genre.name}`
        : 'Самые музыкальные города'

  const ready = !isError && !isPending

  return (
    <section className="hidden sm:block">
      {/* The heading and the switch do not fit one line at the default width, so the switch wraps under it. */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <h2 className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">{heading}</h2>
        <div role="group" aria-label="Как считать" className="flex shrink-0 overflow-hidden rounded-md border border-line">
          <ModeButton label="Всего" active={mode === 'total'} onClick={() => setMode('total')} />
          <ModeButton label="На 100 тыс. жителей" active={mode === 'perCapita'} onClick={() => setMode('perCapita')} divided />
        </div>
      </div>

      {isError && <p className="text-sm text-danger">Не удалось загрузить города. Проверьте, что сервер запущен.</p>}
      {ready && rows.length === 0 && mode === 'total' && <p className="text-sm text-ink-3">Нет данных.</p>}
      {ready && rows.length === 0 && mode === 'perCapita' && (
        <p className="text-sm leading-snug text-ink-2">
          Для этих городов пока нет данных о населении, или в них слишком мало артистов для честного сравнения.
        </p>
      )}

      <ol className="flex flex-col gap-0.5">
        {rows.map(({ city: c, fraction, rate }, i) => (
          <li key={c.id}>
            <button
              onClick={() => selectCity(c.id, { flyTo: { lon: c.lon, lat: c.lat, zoom: 5 } })}
              className={`group relative flex w-full items-center gap-2 overflow-hidden rounded-md px-2 py-1.5 text-left text-sm transition hover:bg-raised ${
                c.id === cityId ? 'bg-raised-2' : ''
              }`}
            >
              <span
                className="absolute inset-y-0 left-0 rounded-md opacity-20"
                style={{ width: `${fraction * 100}%`, background: genre?.color ?? 'var(--accent)' }}
              />
              <span className="relative w-4 text-xs text-ink-3 tabular-nums">{i + 1}</span>
              <span className="relative flex-1 truncate text-ink">{c.name}</span>
              {rate === undefined ? (
                <span className="relative text-xs text-ink-2 tabular-nums">{c.artist_count}</span>
              ) : (
                <span
                  className="relative shrink-0 text-xs tabular-nums"
                  title={`${formatRate(rate)} на 100 тыс. жителей, всего артистов: ${c.artist_count}`}
                >
                  <span className="text-ink">{formatRate(rate)}</span>
                  <span className="text-ink-3"> · {c.artist_count}</span>
                </span>
              )}
            </button>
          </li>
        ))}
      </ol>

      {mode === 'perCapita' && ready && (
        <p className="mt-2 text-[11px] leading-snug text-ink-3">
          {rows.length > 0 && 'Артистов на 100 тыс. жителей · всего артистов. '}
          В рейтинге только города от {MIN_POPULATION / 1000} тыс. жителей, где артистов не меньше {MIN_ARTISTS}.
        </p>
      )}
    </section>
  )
}

function ModeButton(props: { label: string; active: boolean; onClick: () => void; divided?: boolean }) {
  return (
    <button
      onClick={props.onClick}
      aria-pressed={props.active}
      // The container clips overflow, so the focus ring is drawn inside the button.
      className={`px-2 py-1 text-[11px] leading-tight -outline-offset-2 ${props.divided ? 'border-l border-line' : ''} ${
        props.active ? 'bg-raised-2 text-ink' : 'bg-raised text-ink-2 hover:text-ink'
      }`}
    >
      {props.label}
    </button>
  )
}
