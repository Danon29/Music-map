import { useEffect, useState, type ReactNode } from 'react'
import { useCities, useGenres, useYears } from '../api'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { useTourStore } from '../tour/tourStore'
import { activeGenre } from '../genres'

/** How long one year stays on screen while playing. */
const STEP_MS = 300

/**
 * The time machine: a year slider at the bottom of the map. With a year
 * chosen, the whole page shows only artists who had started by then.
 */
export default function TimeMachine() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const year = useMapStore((s) => s.year)
  const setYear = useMapStore((s) => s.setYear)
  const cityId = useMapStore((s) => s.cityId)
  const cluster = useMapStore((s) => s.cluster)
  const tour = useTourStore((s) => s.active)

  const { data: years, isError } = useYears(country, genre)
  const { data: cities, isPlaceholderData } = useCities(country, genre)
  const { data: genres = [] } = useGenres(country)
  const [playing, setPlaying] = useState(false)

  // The span of years to choose from; null until the server has reported one.
  const span =
    years && typeof years.min === 'number' && typeof years.max === 'number' ? { min: years.min, max: years.max } : null
  const hasSpan = span !== null
  const min = span?.min ?? 0
  const max = span?.max ?? 0
  // A year from a shared link has to be checked against the data. Nothing is
  // decided while the span is still loading.
  const settled = isError || years !== undefined

  useEffect(() => {
    if (year === null || !settled) return
    // No dates to travel through (or a server that does not know the
    // feature): showing a year the map cannot honour would mislead.
    if (!hasSpan) setYear(null)
    else setYear(Math.min(Math.max(year, min), max))
  }, [year, settled, hasSpan, min, max, setYear])

  // One year forward per step. The next step waits for the map to receive
  // the current year, so a slow connection slows the film down instead of
  // skipping frames. Autoplay starts only from the play button, never by itself.
  useEffect(() => {
    if (!playing || year === null || !hasSpan || year >= max || isPlaceholderData) return
    const timer = window.setTimeout(() => {
      setYear(year + 1)
      if (year + 1 >= max) setPlaying(false)
    }, STEP_MS)
    return () => window.clearTimeout(timer)
  }, [playing, year, hasSpan, max, isPlaceholderData, setYear])

  // The request failed or is still on its way: the time machine is not offered at all.
  if (!years) return null

  // On a phone the city, the cluster list and the route open as a bottom
  // sheet that would cover the bar, so it is hidden for that time. On a wide
  // screen the bar is centred in the part of the map the windows leave free.
  const rightWindow = tour || cityId !== null || cluster !== null
  const place = `absolute inset-x-2 bottom-10 justify-center sm:left-[340px] sm:bottom-3 sm:px-12 ${
    rightWindow ? 'hidden sm:flex sm:right-[400px]' : 'flex sm:right-0'
  }`
  const bar = 'pointer-events-auto rounded-2xl border border-line bg-surface shadow-panel backdrop-blur-md'

  if (!span) {
    return (
      <div className={place}>
        <p className={`${bar} max-w-sm px-3 py-2 text-xs text-ink-2`}>
          <span className="font-medium text-ink">Машина времени пока не работает.</span> В данных ещё нет годов, когда
          артисты начинали.
        </p>
      </div>
    )
  }

  const on = year !== null
  const toggle = () => {
    setPlaying(false)
    // Starts from the latest year: the map changes least, and the way back is one drag.
    setYear(on ? null : max)
  }
  // Any move by hand stops the film: the visitor has taken over.
  const moveTo = (value: number) => {
    setPlaying(false)
    setYear(Math.min(Math.max(value, min), max))
  }
  const play = () => {
    if (playing) {
      setPlaying(false)
      return
    }
    if (year === null || year >= max) setYear(min)
    setPlaying(true)
  }

  const shown = cities?.reduce((sum, c) => sum + c.artist_count, 0)
  const genreName = activeGenre(genres, genre)?.name

  const toggleButton = (
    <button
      role="switch"
      aria-checked={on}
      onClick={toggle}
      title={on ? 'Выключить и показать всех артистов' : 'Показать карту такой, какой она была в выбранном году'}
      className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-sm font-medium text-ink-2 hover:text-ink"
    >
      <span
        aria-hidden="true"
        className={`flex h-4 w-7 shrink-0 items-center rounded-full border px-0.5 ${
          on ? 'justify-end border-accent bg-accent-soft-2' : 'justify-start border-line-strong bg-raised'
        }`}
      >
        <span className={`h-2.5 w-2.5 rounded-full ${on ? 'bg-accent' : 'bg-ink-3'}`} />
      </span>
      Машина времени
    </button>
  )

  if (!on) {
    return (
      <div className={place}>
        <div className={`${bar} p-1`}>{toggleButton}</div>
      </div>
    )
  }

  return (
    <div className={place}>
      <section aria-label="Машина времени" className={`${bar} flex w-full max-w-md flex-col gap-1.5 px-3 py-2`}>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="-ml-1.5">{toggleButton}</div>
          <div className="flex items-center gap-2">
            <output htmlFor="time-machine-year" className="text-2xl leading-none font-semibold text-ink tabular-nums">
              {year}
            </output>
            <div className="flex overflow-hidden rounded-lg border border-line">
              <IconButton label="На год назад" disabled={year <= min} onClick={() => moveTo(year - 1)}>
                <path d="M15 5l-7 7 7 7" />
              </IconButton>
              <IconButton
                label={playing ? 'Остановить' : year >= max ? 'Проиграть с начала' : 'Проиграть по годам'}
                disabled={min === max}
                onClick={play}
              >
                {playing ? <path d="M8 5v14M16 5v14" /> : <path d="M7 4.5v15l12-7.5-12-7.5Z" fill="currentColor" />}
              </IconButton>
              <IconButton label="На год вперёд" disabled={year >= max} onClick={() => moveTo(year + 1)}>
                <path d="M9 5l7 7-7 7" />
              </IconButton>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-ink-3 tabular-nums">
          <span>{min}</span>
          <input
            id="time-machine-year"
            type="range"
            min={min}
            max={max}
            step={1}
            value={year}
            onChange={(e) => moveTo(Number(e.target.value))}
            aria-label="Год"
            className="min-w-0 flex-1 cursor-pointer"
          />
          <span>{max}</span>
        </div>

        <p className="text-[11px] leading-snug text-ink-2">
          {shown !== undefined && (
            <>
              К {year} году на карте: <span className="text-ink tabular-nums">{shown}</span>{' '}
              {plural(shown, 'артист', 'артиста', 'артистов')}
              {genreName ? ` в жанре «${genreName}»` : ''}.{' '}
            </>
          )}
          {years.unknown > 0
            ? `Не показаны артисты, у которых год начала неизвестен: ${years.unknown} из ${years.known + years.unknown}.`
            : 'Год начала известен у всех артистов.'}
        </p>
      </section>
    </div>
  )
}

function IconButton(props: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.label}
      className="p-1.5 text-ink-2 -outline-offset-2 hover:bg-raised-2 hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-2"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {props.children}
      </svg>
    </button>
  )
}
