import { useCities, useGenres } from '../api'
import ApplyButton from '../apply/ApplyButton'
import AssistantToggle from '../assistant/AssistantToggle'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { setTheme, useTheme } from '../theme'
import TourToggle from '../tour/TourToggle'
import RandomCity from './RandomCity'
import Search from './Search'
import TopCities from './TopCities'
import CollapseButton from './CollapseButton'
import Window from './Window'
import { activeGenre, chosenGenres, toggleGenre } from '../genres'

export default function Sidebar() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const setGenre = useMapStore((s) => s.setGenre)

  const { data: genres = [] } = useGenres(country)
  const { data: cities = [], isError, isPending } = useCities(country, genre)

  const theme = useTheme()
  const active = activeGenre(genres, genre)
  const chosen = chosenGenres(genre)
  const total = cities.reduce((sum, c) => sum + c.artist_count, 0)

  return (
    <Window
      id="sidebar"
      initial={() => ({ x: 12, y: 12, width: 320, height: 'auto' })}
      minWidth={260}
      // The main panel stays where it is; only its size changes.
      draggable={false}
      mobileClassName="w-full"
    >
    <aside className="scroll-thin flex h-full w-full flex-col gap-4 overflow-visible rounded-2xl border border-line bg-surface p-4 shadow-panel backdrop-blur-md sm:max-h-[calc(100dvh-1.5rem)] sm:overflow-y-auto">
      {/* Two rows: what this is, with the window's own small controls; then the two modes. */}
      <header className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-lg leading-tight font-semibold text-ink">Музыкальная карта России</h1>
            <p className="mt-0.5 text-xs text-ink-2">
              {total} {plural(total, 'артист', 'артиста', 'артистов')} · {cities.length}{' '}
              {plural(cities.length, 'город', 'города', 'городов')}
            </p>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <button
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
              title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              className="shrink-0 rounded-lg border border-line bg-raised p-2 text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {theme === 'dark' ? (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                  </>
                ) : (
                  <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" />
                )}
              </svg>
            </button>
            <CollapseButton id="sidebar" className="border border-line bg-raised" />
          </div>
        </div>
        {/* The toggles bring their own width and margin; here they share the row equally. */}
        <div className="grid grid-cols-2 gap-2 [&>button]:ml-0 [&>button]:w-full [&>button]:justify-center">
          <TourToggle />
          <AssistantToggle />
        </div>
      </header>

      <Search />
      <RandomCity />

      <section>
        <h2 className="mb-2 flex items-baseline justify-between gap-2 text-[11px] font-medium tracking-wider text-ink-3 uppercase">
          Жанр
          <span className="font-normal tracking-normal normal-case">
            {chosen.length > 1 ? `выбрано ${chosen.length}` : 'можно выбрать несколько'}
          </span>
        </h2>
        {/* A row of chips to swipe on a phone; on a wide screen two even columns,
            names on the left and counts in a column on the right. */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 sm:grid sm:grid-cols-2 sm:gap-1 sm:overflow-visible sm:pb-0">
          <Chip label="Все жанры" wide active={genre === null} onClick={() => setGenre(null)} />
          {genres
            .filter((g) => g.count > 0)
            .map((g) => (
              <Chip
                key={g.slug}
                label={g.name}
                count={g.count}
                color={g.color}
                active={chosen.includes(g.slug)}
                // Several genres can be on at once: a click adds or removes one.
                onClick={() => setGenre(toggleGenre(genre, g.slug, genres))}
              />
            ))}
        </div>
      </section>

      <TopCities cities={cities} genre={active} isError={isError} isPending={isPending} />
      <ApplyButton />
    </aside>
    </Window>
  )
}

function Chip(props: {
  label: string
  count?: number
  color?: string
  /** Takes the whole row of the two-column list. */
  wide?: boolean
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={props.onClick}
      aria-pressed={props.active}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs sm:min-w-0 sm:shrink sm:rounded-lg sm:px-2 sm:py-1.5 ${
        props.wide ? 'sm:col-span-2 sm:justify-center' : ''
      } ${
        props.active
          ? 'border-line-strong bg-raised-2 font-medium text-ink'
          : 'border-transparent bg-raised text-ink-2 hover:border-line-strong hover:text-ink'
      }`}
    >
      {props.color && (
        <span className="h-2 w-2 shrink-0 rounded-full ring-1 ring-line-strong" style={{ background: props.color }} />
      )}
      <span className="sm:truncate">{props.label}</span>
      {props.count !== undefined && <span className="text-ink-3 tabular-nums sm:ml-auto">{props.count}</span>}
    </button>
  )
}
