import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useCities, useCityArtists, useCityVenues, useGenres, usePlaces, type City, type Genre } from '../api'
import ClusterPanel from '../panel/ClusterPanel'
import { AgentFootnote, AgentMark } from '../panel/ForeignAgent'
import { cityWindowFrame } from '../panel/frames'
import Window from '../panel/Window'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { distanceKm, routeKm, shortRoute } from './route'
import { SHORTLIST, downloadText, loadSheet, toCsv, type TourSheet } from './export'
import TourPrint from './TourPrint'
import VenueField from './VenueField'
import { VENUE_KINDS } from './venueKinds'
import { EMPTY_PLAN, STATUS_LABELS, encodePlan, type BookingStatus } from './tourStore'
import { useTourStore } from './tourStore'
import CollapseButton from '../panel/CollapseButton'
import { activeGenre } from '../genres'

const SIZES = [5, 7, 10] as const
/** How many local artists are offered as a support act in each city. */

const km = (value: number) => `${Math.round(value).toLocaleString('ru-RU')} км`

/** The tour route: its stops in order and, for each stop, local artists to open the show. */
export default function TourPanel() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const cluster = useMapStore((s) => s.cluster)
  const stops = useTourStore((s) => s.stops)
  const pendingIds = useTourStore((s) => s.pendingIds)
  const setActive = useTourStore((s) => s.setActive)
  const setStops = useTourStore((s) => s.setStops)
  const clear = useTourStore((s) => s.clear)
  const resolvePending = useTourStore((s) => s.resolvePending)

  const { data: genres = [] } = useGenres(country)
  // Sorted by the number of artists in the chosen genre: the source of a suggested route.
  const { data: ranked = [], isPlaceholderData } = useCities(country, genre)
  // A shared link may name cities that the genre filter hides, so it is read against all of them.
  // It must not depend on the time machine either, and it needs the big cities that have no artists.
  const { data: withArtists } = useCities(country, null, { allYears: true })
  const { data: places } = usePlaces(country)
  const allCities = useMemo(() => {
    if (!withArtists || !places) return undefined
    const known = new Set(withArtists.map((c) => c.id))
    return [...withArtists, ...places.filter((p) => !known.has(p.id))]
  }, [withArtists, places])

  const [size, setSize] = useState<(typeof SIZES)[number]>(7)
  const [copy, setCopy] = useState<{ ok: boolean; link: string } | null>(null)
  const queryClient = useQueryClient()
  // The sheet being printed, and what the export buttons are doing or why they failed.
  const [printing, setPrinting] = useState<TourSheet | null>(null)
  const [exportState, setExportState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const printed = useCallback(() => setPrinting(null), [])
  // Stops folded to one line, by city id. A long route is hard to scroll otherwise.
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set())
  const toggleFolded = (cityId: number) =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(cityId)) next.add(cityId)
      return next
    })

  useEffect(() => {
    if (pendingIds && allCities) resolvePending(allCities)
  }, [pendingIds, allCities, resolvePending])

  // A clicked cluster shows its cities in this window; closing the list brings the route back.
  if (cluster) return <ClusterPanel />

  const active = activeGenre(genres, genre)
  // While the list for a new genre is loading, the old one would give a wrong route.
  const canSuggest = ranked.length > 0 && !isPlaceholderData
  const suggest = () => {
    setStops(shortRoute(ranked.slice(0, size)))
    setCopy(null)
  }

  const copyLink = async () => {
    // Title, dates and notes travel in the link too, so the recipient sees the same plan.
    const { title, plans } = useTourStore.getState()
    const inRoute = Object.fromEntries(stops.flatMap((c) => (plans[c.id] ? [[c.id, plans[c.id]]] : [])))
    const plan = encodePlan(title, inRoute)
    const query = `?tour=${stops.map((c) => c.id).join(',')}${genre ? `&genre=${encodeURIComponent(genre)}` : ''}${plan ? `&plan=${plan}` : ''}`
    const link = `${window.location.origin}${window.location.pathname}${query}`
    let ok = true
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      // No clipboard access (a page opened without https, or a refused permission).
      ok = false
    }
    setCopy({ ok, link })
    // A failed copy leaves the link on screen until it is copied by hand.
    if (ok) window.setTimeout(() => setCopy((c) => (c?.link === link ? null : c)), 2500)
  }

  /** Gathers the shortlists of all stops, then hands the sheet to one of the formats. */
  const exportTour = async (deliver: (sheet: TourSheet) => void) => {
    setExportState('loading')
    try {
      deliver(await loadSheet(queryClient, stops, genre, active?.name ?? null))
      setExportState('idle')
    } catch {
      setExportState('failed')
    }
  }

  return (
    <Window id="city" initial={cityWindowFrame} minWidth={320} minHeight={260} mobileClassName="h-[55vh] w-full">
      <aside className="flex h-full w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-panel backdrop-blur-md sm:rounded-2xl">
        {printing && <TourPrint sheet={printing} genres={genres} onDone={printed} />}
        <header className="window-drag flex items-start justify-between gap-3 border-b border-line p-4 sm:cursor-move">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-ink">Тур</h2>
            <p className="text-xs text-ink-2">
              {stops.length === 0
                ? 'Маршрут пока пуст'
                : `${stops.length} ${plural(stops.length, 'город', 'города', 'городов')} · ${km(routeKm(stops))}`}
              {active ? ` · ${active.name}` : ''}
            </p>
          </div>
          <div className="flex shrink-0">
          <CollapseButton id="city" />
          <button
            onClick={() => setActive(false)}
            aria-label="Выйти из режима тура"
            className="rounded-lg p-2 text-ink-2 hover:bg-raised-2 hover:text-ink"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          </div>
        </header>

        {stops.length > 0 && (
          <div className="flex flex-col gap-2 border-b border-line p-3">
            <TitleField />
            {/* Three rows, one job each: fill the route, send it out, tidy the list. */}
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-xs">
              <span className="text-ink-3">Автоподбор</span>
              <div className="flex items-center gap-2">
                <SizePicker size={size} onChange={setSize} />
                <span className="text-ink-3">городов</span>
                <button
                  onClick={suggest}
                  disabled={!canSuggest}
                  title="Заменит текущий маршрут городами, где больше всего артистов выбранного жанра"
                  className={`${QUIET} ml-auto`}
                >
                  Подобрать
                </button>
              </div>

              <span className="text-ink-3">Поделиться</span>
              <div className="grid grid-cols-3 overflow-hidden rounded-lg border border-line">
                <button onClick={copyLink} className={SEGMENT} title="Скопировать ссылку на этот маршрут">
                  Ссылка
                </button>
                <button
                  onClick={() => exportTour(setPrinting)}
                  disabled={exportState === 'loading'}
                  title="Откроется окно печати: выберите «Сохранить как PDF»"
                  className={`${SEGMENT} border-l border-line`}
                >
                  PDF
                </button>
                <button
                  onClick={() =>
                    exportTour((sheet) =>
                      downloadText(
                        `tour-${sheet.createdAt.toISOString().slice(0, 10)}.csv`,
                        toCsv(sheet, genres),
                        'text/csv;charset=utf-8',
                      ),
                    )
                  }
                  disabled={exportState === 'loading'}
                  title="Файл CSV, открывается в Excel двойным щелчком"
                  className={`${SEGMENT} border-l border-line`}
                >
                  Excel
                </button>
              </div>

              <span className="text-ink-3">Список</span>
              <div className="flex items-center gap-2">
                {stops.length > 1 && (
                  <button
                    onClick={() => setFolded(stops.every((c) => folded.has(c.id)) ? new Set() : new Set(stops.map((c) => c.id)))}
                    className={QUIET}
                  >
                    {stops.every((c) => folded.has(c.id)) ? 'Развернуть все' : 'Свернуть все'}
                  </button>
                )}
                <button
                  onClick={() => {
                    clear()
                    setCopy(null)
                  }}
                  title="Убрать все города, название и заметки"
                  className={`${QUIET} ml-auto hover:border-danger hover:text-danger`}
                >
                  Очистить
                </button>
              </div>
            </div>
            <p role="status" className="text-xs text-ink-2 empty:hidden">
              {copy?.ok && 'Ссылка скопирована.'}
              {copy && !copy.ok && 'Скопируйте ссылку вручную:'}
              {exportState === 'loading' && 'Собираем данные…'}
              {exportState === 'failed' && (
                <span className="text-danger">Не удалось загрузить группы. Проверьте соединение и повторите.</span>
              )}
            </p>
            {copy && !copy.ok && (
              <input
                readOnly
                value={copy.link}
                aria-label="Ссылка на маршрут"
                onFocus={(e) => e.target.select()}
                className="w-full rounded-lg border border-line bg-raised px-3 py-1.5 text-xs text-ink outline-none focus:border-accent"
              />
            )}
          </div>
        )}

        <div className="scroll-thin flex flex-1 flex-col gap-2 overflow-y-auto p-3">
          {stops.length === 0 && pendingIds && <p className="p-2 text-sm text-ink-3">Загружаем маршрут…</p>}
          {stops.length === 0 && !pendingIds && (
            <div className="flex flex-col gap-3 p-2 text-sm text-ink-2">
              <p className="font-medium text-ink">Соберите маршрут тура</p>
              <p>
                Нажимайте на города на карте: каждый встанет в конец маршрута. Повторное нажатие убирает город. Под
                каждым городом появятся основанные в нём группы, которых можно позвать на разогрев. Полые точки — крупные
                города, по которым музыкантов в базе нет: их тоже можно включить в маршрут.
              </p>
              <p>
                Или начните с готового маршрута по городам, где больше всего артистов
                {active ? ` в жанре «${active.name}»` : ''}. Порядок подберём так, чтобы переезды были короче.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <SizePicker size={size} onChange={setSize} />
                <button
                  onClick={suggest}
                  disabled={!canSuggest}
                  className="rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent-ink hover:bg-accent-soft-2 disabled:opacity-50"
                >
                  Предложить маршрут
                </button>
              </div>
            </div>
          )}
          {stops.length > 0 && (
            <ol className="flex flex-col gap-2">
              {stops.map((city, i) => (
                <Stop
                  key={city.id}
                  city={city}
                  order={i + 1}
                  last={i === stops.length - 1}
                  fromPrevious={i > 0 ? distanceKm(stops[i - 1], city) : null}
                  previousCityId={i > 0 ? stops[i - 1].id : null}
                  folded={folded.has(city.id)}
                  onToggle={() => toggleFolded(city.id)}
                  genre={genre}
                  genreName={active?.name ?? genre}
                  genres={genres}
                />
              ))}
            </ol>
          )}
        </div>
      </aside>
    </Window>
  )
}

function SizePicker({ size, onChange }: { size: number; onChange: (size: (typeof SIZES)[number]) => void }) {
  return (
    <div className="flex items-center text-xs text-ink-2" role="group" aria-label="Сколько городов подобрать">
      <div className="flex overflow-hidden rounded-lg border border-line">
        {SIZES.map((n) => (
          <button
            key={n}
            onClick={() => onChange(n)}
            aria-pressed={size === n}
            className={`h-8 px-2.5 tabular-nums -outline-offset-2 ${
              size === n ? 'bg-raised-2 text-ink' : 'text-ink-2 hover:bg-raised'
            }`}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  )
}

/** A plain bordered button of the toolbar; every control there is this tall. */
const QUIET =
  'h-8 rounded-lg border border-line px-3 text-xs text-ink-2 hover:bg-raised hover:text-ink disabled:cursor-default disabled:opacity-50'
const SEGMENT =
  'h-8 text-xs text-ink-2 -outline-offset-2 hover:bg-raised hover:text-ink disabled:cursor-default disabled:opacity-50'

/** Short names for a row of links under a group. */
const LINK_NAMES: [kind: string, name: string][] = [
  ['yandex', 'Яндекс Музыка'],
  ['spotify', 'Spotify'],
  ['youtube', 'YouTube'],
  ['bandcamp', 'Bandcamp'],
  ['vk', 'ВКонтакте'],
  ['telegram', 'Telegram'],
  ['site', 'сайт'],
]

const FIELD =
  'h-8 w-full rounded-lg border border-line bg-surface-solid px-2 text-xs text-ink outline-none focus:border-accent'

/** "2027-03-14" as "14 марта"; noon keeps the day the same in any time zone. */
const shortDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })

/** Whole days from one YYYY-MM-DD date to another; negative when the second is earlier. */
function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000)
}

function TitleField() {
  const title = useTourStore((s) => s.title)
  const setTitle = useTourStore((s) => s.setTitle)
  return (
    <input
      type="text"
      value={title}
      maxLength={120}
      onChange={(e) => setTitle(e.target.value)}
      placeholder="Название тура"
      aria-label="Название тура"
      className="w-full rounded-lg border border-line bg-raised px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
    />
  )
}

function Stop({
  city,
  order,
  last,
  fromPrevious,
  previousCityId,
  folded,
  onToggle,
  genre,
  genreName,
  genres,
}: {
  city: City
  order: number
  last: boolean
  /** Kilometres from the stop before; null for the first stop. */
  fromPrevious: number | null
  /** To count the days between the two concerts. */
  previousCityId: number | null
  /** Folded, the stop shows its header and a one-line summary of the plan. */
  folded: boolean
  onToggle: () => void
  genre: string | null
  genreName: string | null
  genres: Genre[]
}) {
  const plan = useTourStore((s) => s.plans[city.id]) ?? EMPTY_PLAN
  const previousDate = useTourStore((s) => (previousCityId === null ? '' : (s.plans[previousCityId]?.date ?? '')))
  const setPlan = useTourStore((s) => s.setPlan)
  const gap = plan.date && previousDate ? daysBetween(previousDate, plan.date) : null
  const move = useTourStore((s) => s.move)
  const remove = useTourStore((s) => s.remove)
  // Only groups: a group is tied to the city it was formed in, while a solo
  // artist is tied to the place of birth and may live anywhere by now. The
  // server sends the most popular first, so the head of the list is the shortlist.
  const { data: artists, isLoading, isError } = useCityArtists(city.id, genre)
  // Groups that asked to open come first: they are the ones to write to.
  const shortlist = (artists ?? [])
    .filter((a) => a.kind === 'group')
    .sort((a, b) => Number(b.open_to_support === true) - Number(a.open_to_support === true))
    .slice(0, SHORTLIST)
  // Venues from OpenStreetMap to pick from; typing a venue of one's own stays possible.
  const { data: found } = useCityVenues(city.id)
  const venues = found?.venues ?? []
  const chosenVenue = venues.find((v) => v.name === plan.venue)

  return (
    <li className="rounded-xl border border-line bg-raised p-3">
      <div className="flex items-center gap-2">
        {/* The whole title folds the stop. Its mark is a triangle on the left,
            well away from the arrows on the right, which move the stop in the route. */}
        <button
          onClick={onToggle}
          aria-expanded={!folded}
          title={folded ? 'Развернуть' : 'Свернуть'}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left hover:bg-raised-2"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="currentColor"
            aria-hidden="true"
            className={`shrink-0 text-ink-3 transition-transform duration-150 ${folded ? '' : 'rotate-90'}`}
          >
            <path d="M3 1l5 4-5 4z" />
          </svg>
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-ink tabular-nums">
            {order}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-ink">{city.name}</span>
            <span className="block text-xs text-ink-3">
              {fromPrevious === null ? 'Начало маршрута' : `${km(fromPrevious)} от предыдущего города`}
            </span>
          </span>
        </button>
        <div className="flex shrink-0">
          <IconButton label={`Раньше в маршруте: ${city.name}`} disabled={order === 1} onClick={() => move(city.id, -1)}>
            <path d="M12 19V5M6 11l6-6 6 6" />
          </IconButton>
          <IconButton label={`Позже в маршруте: ${city.name}`} disabled={last} onClick={() => move(city.id, 1)}>
            <path d="M12 5v14M6 13l6 6 6-6" />
          </IconButton>
          <IconButton label={`Убрать из маршрута: ${city.name}`} onClick={() => remove(city.id)}>
            <path d="M6 6l12 12M18 6L6 18" />
          </IconButton>
        </div>
      </div>

      {folded ? (
        <p className="mt-2 truncate text-xs text-ink-2">
          {[
            plan.date ? shortDate(plan.date) : 'дата не выбрана',
            plan.venue,
            shortlist.find((a) => a.id === plan.groupId)?.name,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ) : (
      <>
      <div className="mt-3 grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[11px] text-ink-3">
          Дата концерта
          <input
            type="date"
            value={plan.date}
            onChange={(e) => setPlan(city.id, { date: e.target.value })}
            className={FIELD}
          />
        </label>
        <VenueField
          value={plan.venue}
          venues={venues}
          inputClassName={FIELD}
          onChange={(venue) => setPlan(city.id, { venue })}
        />
        <label className="col-span-2 flex flex-col gap-0.5 text-[11px] text-ink-3">
          Заметка
          <textarea
            value={plan.note}
            maxLength={500}
            rows={1}
            onChange={(e) => setPlan(city.id, { note: e.target.value })}
            className={`${FIELD} h-auto min-h-8 resize-y py-1.5`}
          />
        </label>
      </div>
      {chosenVenue ? (
        <p className="mt-1 text-xs text-ink-2">
          {[
            VENUE_KINDS[chosenVenue.kind] ?? chosenVenue.kind,
            chosenVenue.address,
            chosenVenue.capacity ? `до ${chosenVenue.capacity} чел.` : '',
            chosenVenue.phone,
          ]
            .filter(Boolean)
            .join(' · ')}
          {chosenVenue.website && (
            <>
              {' · '}
              <a href={chosenVenue.website} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-2 hover:no-underline">
                сайт
              </a>
            </>
          )}
        </p>
      ) : (
        found?.loaded && (
          <p className="mt-1 text-[11px] text-ink-3">
            {venues.length > 0
              ? `В списке площадок: ${venues.length}, по данным OpenStreetMap. Цены и условия уточняйте у площадки.`
              : 'В OpenStreetMap площадок для этого города не нашлось. Впишите свою.'}
          </p>
        )
      )}
      {gap !== null && (
        <p className={`mt-1 text-xs ${gap < 0 ? 'text-danger' : 'text-ink-3'}`}>
          {gap < 0
            ? 'Дата раньше, чем концерт в предыдущем городе.'
            : gap === 0
              ? 'В тот же день, что и предыдущий концерт.'
              : `Через ${gap} ${plural(gap, 'день', 'дня', 'дней')} после предыдущего концерта.`}
        </p>
      )}

      <h4 className="mt-3 text-[11px] font-medium tracking-wider text-ink-3 uppercase">На разогрев · местные группы</h4>
      {isLoading && <p className="mt-1 text-sm text-ink-3">Загружаем…</p>}
      {isError && <p className="mt-1 text-sm text-danger">Не удалось загрузить артистов.</p>}
      {artists && shortlist.length === 0 && (
        <p className="mt-1 text-sm text-ink-2">
          {city.artist_count === 0
            ? 'Информации о музыкантах в этом городе нет. Город можно оставить в маршруте, разогрев придётся искать самим.'
            : genre
              ? `В этом городе нет групп в жанре «${genreName}».`
              : 'В этом городе пока нет групп.'}
        </p>
      )}
      {shortlist.length > 0 && (
        <ul className="mt-1.5 flex flex-col gap-1.5">
          {shortlist.map((artist) => {
            const chosen = plan.groupId === artist.id
            const links = LINK_NAMES.flatMap(([kind, name]) => {
              const url = artist.links.find((l) => l.kind === kind)?.url
              return url ? [{ name, url }] : []
            })
            const genreLine = artist.genres
              .map((slug) => genres.find((g) => g.slug === slug)?.name.toLowerCase())
              .filter(Boolean)
              .join(' · ')
            return (
              // Name and genres in words, links as plain text links: the colour
              // is kept for the one group that was chosen.
              <li
                key={artist.id}
                className={`rounded-lg border px-2.5 py-2 ${chosen ? 'border-accent bg-accent-soft' : 'border-line'}`}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-baseline gap-0.5 text-sm font-medium text-ink">
                      <span className="truncate">{artist.name}</span>
                      <AgentMark artist={artist} />
                    </p>
                    <p className="truncate text-xs text-ink-3">
                      {artist.open_to_support === true && <span className="text-accent-ink">готовы на разогрев · </span>}
                      {genreLine}
                    </p>
                  </div>
                  <button
                    onClick={() => setPlan(city.id, chosen ? { groupId: null, status: '' } : { groupId: artist.id, status: '' })}
                    aria-pressed={chosen}
                    title={chosen ? 'Снять выбор' : 'Выбрать эту группу на разогрев'}
                    className={`h-7 shrink-0 rounded-lg border px-2.5 text-xs ${
                      chosen ? 'border-accent text-accent-ink' : 'border-line text-ink-2 hover:bg-raised-2 hover:text-ink'
                    }`}
                  >
                    {chosen ? 'Выбрана' : 'Выбрать'}
                  </button>
                </div>
                <p className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs text-ink-2">
                  {links.map((l) => (
                    <a
                      key={l.name}
                      href={l.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline decoration-line-strong underline-offset-2 hover:text-ink hover:decoration-current"
                    >
                      {l.name}
                    </a>
                  ))}
                  {links.length === 0 && !artist.contact && <span className="text-ink-3">ссылок нет</span>}
                  {artist.contact && <span>{artist.contact}</span>}
                </p>
                {chosen && (
                  <label className="mt-2 flex items-center gap-2 text-xs text-ink-2">
                    Переговоры
                    <select
                      value={plan.status}
                      onChange={(e) => setPlan(city.id, { status: e.target.value as BookingStatus })}
                      className="h-7 rounded-lg border border-line bg-surface-solid px-2 text-xs text-ink outline-none focus:border-accent"
                    >
                      {Object.entries(STATUS_LABELS).map(([value, label]) => (
                        <option key={value} value={value} className="bg-surface-solid">
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {/* Required by law next to every name marked with an asterisk. */}
      <AgentFootnote artists={shortlist} className="mt-2" />
      </>
      )}
    </li>
  )
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="rounded-lg p-1.5 text-ink-2 hover:bg-raised-2 hover:text-ink disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-2"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    </button>
  )
}
