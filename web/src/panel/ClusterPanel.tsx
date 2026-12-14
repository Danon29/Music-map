import { useGenres } from '../api'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { useTourStore } from '../tour/tourStore'
import { cityWindowFrame } from './frames'
import Window from './Window'
import CollapseButton from './CollapseButton'
import { activeGenre } from '../genres'

/**
 * The cities inside a clicked cluster, biggest first. A click opens the city;
 * in tour mode it adds the city to the route or takes it out.
 */
export default function ClusterPanel() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const cluster = useMapStore((s) => s.cluster)
  const selectCity = useMapStore((s) => s.selectCity)
  const closePanel = useMapStore((s) => s.closePanel)
  const tour = useTourStore((s) => s.active)
  const stops = useTourStore((s) => s.stops)
  const toggleStop = useTourStore((s) => s.toggle)
  const { data: genres = [] } = useGenres(country)

  if (!cluster) return null
  const { cities } = cluster
  const artists = cities.reduce((sum, c) => sum + c.artist_count, 0)
  const max = cities[0]?.artist_count ?? 1
  const active = activeGenre(genres, genre)

  return (
    <Window id="city" initial={cityWindowFrame} minWidth={320} minHeight={260} mobileClassName="h-[55vh] w-full">
      <aside className="flex h-full w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-panel backdrop-blur-md sm:rounded-2xl">
        <header className="window-drag flex items-start justify-between gap-3 border-b border-line p-4 sm:cursor-move">
          <div className="min-w-0">
            {tour && (
              // In tour mode the list stands in for the route, so closing it leads back there.
              <button
                onClick={closePanel}
                className="mb-1 flex items-center gap-1 rounded text-xs text-ink-2 hover:text-ink"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 5l-7 7 7 7" />
                </svg>
                К маршруту{stops.length > 0 ? ` · ${stops.length} ${plural(stops.length, 'город', 'города', 'городов')}` : ''}
              </button>
            )}
            <h2 className="truncate text-lg font-semibold text-ink">
              {cities.length} {plural(cities.length, 'город', 'города', 'городов')} рядом
            </h2>
            <p className="text-xs text-ink-2">
              {artists} {plural(artists, 'артист', 'артиста', 'артистов')}
              {active ? ` · ${active.name}` : ''} · {tour ? 'нажмите на город, чтобы добавить его в маршрут' : 'выберите город'}
            </p>
          </div>
          <div className="flex shrink-0">
          <CollapseButton id="city" />
          <button
            onClick={closePanel}
            aria-label={tour ? 'Закрыть список и вернуться к маршруту' : 'Закрыть'}
            className="rounded-lg p-2 text-ink-2 hover:bg-raised-2 hover:text-ink"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          </div>
        </header>

        <ol className="scroll-thin flex flex-1 flex-col gap-0.5 overflow-y-auto p-3">
          {cities.map((c) => {
            const color = genres.find((g) => g.slug === c.top_genre)?.color ?? '#64748b'
            // The place of the city in the route, from 1; 0 when it is not in it.
            const order = tour ? stops.findIndex((s) => s.id === c.id) + 1 : 0
            return (
              <li key={c.id}>
                <button
                  onClick={() => (tour ? toggleStop(c) : selectCity(c.id, { flyTo: { lon: c.lon, lat: c.lat, zoom: 6 } }))}
                  aria-pressed={tour ? order > 0 : undefined}
                  title={tour ? (order > 0 ? 'Убрать из маршрута' : 'Добавить в маршрут') : undefined}
                  className="relative flex w-full items-center gap-2.5 overflow-hidden rounded-md px-2 py-2 text-left text-sm -outline-offset-2 hover:bg-raised"
                >
                  <span
                    className="absolute inset-y-0 left-0 rounded-md opacity-15"
                    style={{ width: `${(c.artist_count / max) * 100}%`, background: color }}
                  />
                  <span className="relative h-2 w-2 shrink-0 rounded-full ring-1 ring-line-strong" style={{ background: color }} />
                  <span className="relative flex-1 truncate text-ink">{c.name}</span>
                  {order > 0 && (
                    <span className="relative rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-ink">
                      {order}-й в маршруте
                    </span>
                  )}
                  <span className="relative text-xs text-ink-2 tabular-nums">{c.artist_count}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </aside>
    </Window>
  )
}
