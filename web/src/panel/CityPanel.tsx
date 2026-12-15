import { useState } from 'react'
import { useCities, useCityArtists, useGenres, type Artist, type Genre } from '../api'
import { plural } from '../plural'
import { useMapStore } from '../store'
import ArtistCard from './ArtistCard'
import ArtistPage from './ArtistPage'
import ClusterPanel from './ClusterPanel'
import { cityWindowFrame } from './frames'
import GenrePortrait from './GenrePortrait'
import Window from './Window'
import CollapseButton from './CollapseButton'
import { activeGenre } from '../genres'

const PAGE = 40

const PLATFORMS: Record<string, string> = {
  yandex: 'Яндекс Музыка',
  spotify: 'Spotify',
  youtube: 'YouTube',
  bandcamp: 'Bandcamp',
}
const CONTACT_KINDS = ['vk', 'telegram', 'site']

type Filters = {
  text: string
  kind: 'all' | 'group' | 'person'
  /** A link kind the artist must have, or '' for any. */
  platform: string
  withContacts: boolean
  sort: 'popular' | 'name'
}

const NO_FILTERS: Filters = { text: '', kind: 'all', platform: '', withContacts: false, sort: 'popular' }

/** The server sends artists most popular first; that order is kept unless sorting by name. */
function applyFilters(artists: Artist[], f: Filters) {
  const text = f.text.trim().toLowerCase()
  const out = artists.filter((a) => {
    if (f.kind !== 'all' && a.kind !== f.kind) return false
    if (text && !a.name.toLowerCase().includes(text)) return false
    if (f.platform && !a.links.some((l) => l.kind === f.platform)) return false
    if (f.withContacts && !a.contact && !a.links.some((l) => CONTACT_KINDS.includes(l.kind))) return false
    return true
  })
  if (f.sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  return out
}

export default function CityPanel() {
  const country = useMapStore((s) => s.country)
  const genre = useMapStore((s) => s.genre)
  const cityId = useMapStore((s) => s.cityId)
  const pinned = useMapStore((s) => s.pinned)
  const selectCity = useMapStore((s) => s.selectCity)
  const setGenre = useMapStore((s) => s.setGenre)
  const cluster = useMapStore((s) => s.cluster)
  const closePanel = useMapStore((s) => s.closePanel)

  const { data: genres = [] } = useGenres(country)
  // The unfiltered list knows the city name even when the genre filter hides the city.
  const { data: allCities = [] } = useCities(country, null, { allYears: true })
  const { data: artists, isLoading, isError } = useCityArtists(cityId, genre)

  // Filters stay as they are when another city is opened.
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const set = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch })
  // The artist whose page is open. Tied to the city, so another city starts from its list.
  // Lives in the store so the page can also be opened from outside this panel.
  const opened = useMapStore((s) => s.openedArtist)
  const openArtist = useMapStore((s) => s.openArtist)
  const closeArtist = useMapStore((s) => s.closeArtist)

  // No city chosen: the list of a clicked cluster, if any.
  if (cityId === null) return <ClusterPanel />
  const city = allCities.find((c) => c.id === cityId)
  const active = activeGenre(genres, genre)
  const total = artists?.length ?? 0
  const filtered = applyFilters(artists ?? [], filters)
  const list = filtered.filter((a) => a.id !== pinned?.id)
  const filtering = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS)
  const page = opened && opened.cityId === cityId ? opened.artist : null
  const open = (artist: Artist) => openArtist(cityId, artist)

  return (
    <Window
      id="city"
      initial={cityWindowFrame}
      minWidth={320}
      minHeight={260}
      mobileClassName="h-[55vh] w-full"
    >
      <aside className="flex h-full w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-panel backdrop-blur-md sm:rounded-2xl">
        <header className="window-drag flex items-start justify-between gap-3 border-b border-line p-4 sm:cursor-move">
          <div className="min-w-0">
            {cluster && (
              <button
                onClick={() => selectCity(null)}
                className="mb-1 flex items-center gap-1 rounded text-xs text-ink-2 hover:text-ink"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 5l-7 7 7 7" />
                </svg>
                {cluster.cities.length} {plural(cluster.cities.length, 'город', 'города', 'городов')} рядом
              </button>
            )}
            <h2 className="truncate text-lg font-semibold text-ink">{city?.name ?? 'Город'}</h2>
            <p className="text-xs text-ink-2">
              {artists
                ? `${filtering ? `${filtered.length} из ` : ''}${total} ${plural(total, 'артист', 'артиста', 'артистов')}${active ? ` · ${active.name}` : ''}`
                : ' '}
            </p>
          </div>
          <div className="flex shrink-0">
          <CollapseButton id="city" />
          <button
            onClick={closePanel}
            aria-label="Закрыть"
            className="rounded-lg p-2 text-ink-2 hover:bg-raised-2 hover:text-ink"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          </div>
        </header>

        {page ? (
          <ArtistPage
            key={page.id}
            artist={page}
            cityName={city?.name ?? 'К списку'}
            genres={genres}
            onBack={closeArtist}
          />
        ) : (
        <>
        <GenrePortrait cityId={cityId} />
        <div className="flex flex-col gap-2 border-b border-line p-3">
          <input
            type="search"
            value={filters.text}
            onChange={(e) => set({ text: e.target.value })}
            placeholder="Найти в этом городе"
            className="h-9 w-full rounded-lg border border-line bg-raised px-3 text-sm text-ink placeholder:text-ink-3 outline-none focus:border-accent"
          />
          <div className="flex gap-1.5">
            <div className="flex flex-1 overflow-hidden rounded-lg border border-line text-xs">
              {(
                [
                  ['all', 'Все'],
                  ['group', 'Группы'],
                  ['person', 'Исполнители'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  onClick={() => set({ kind: value })}
                  aria-pressed={filters.kind === value}
                  className={`h-8 flex-auto px-2 text-center -outline-offset-2 ${
                    filters.kind === value ? 'bg-raised-2 text-ink' : 'text-ink-2 hover:bg-raised'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              onClick={() => set({ withContacts: !filters.withContacts })}
              aria-pressed={filters.withContacts}
              title="Только те, у кого есть соцсети, сайт или контакт"
              className={`h-8 shrink-0 rounded-lg border px-2.5 text-xs ${
                filters.withContacts
                  ? 'border-line-strong bg-raised-2 text-ink'
                  : 'border-line text-ink-2 hover:bg-raised'
              }`}
            >
              С контактами
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Select
              label="Где слушать"
              value={filters.platform}
              onChange={(platform) => set({ platform })}
              options={[['', 'Любая площадка'], ...Object.entries(PLATFORMS)]}
            />
            <Select
              label="Порядок"
              value={filters.sort}
              onChange={(sort) => set({ sort: sort as Filters['sort'] })}
              options={[
                ['popular', 'Сначала известные'],
                ['name', 'По алфавиту'],
              ]}
            />
          </div>
        </div>

        <div className="scroll-thin flex flex-1 flex-col gap-2 overflow-y-auto p-3">
          {/* What "from this city" means here: the data knows no current address. */}
          {total > 0 && (
            <p className="px-1 text-[11px] leading-snug text-ink-3">
              Артисты из Википедии показаны по городу основания группы или месту рождения исполнителя. Те, кто
              добавился сам, указали свой нынешний город.
            </p>
          )}
          {pinned && <ArtistCard artist={pinned} genres={genres} highlighted onOpen={() => open(pinned)} />}
          {isLoading && <p className="p-2 text-sm text-ink-3">Загружаем…</p>}
          {isError && <p className="p-2 text-sm text-danger">Не удалось загрузить артистов.</p>}
          {artists && total === 0 && (
            <div className="p-2 text-sm text-ink-2">
              {genre ? (
                <>
                  <p>В этом городе нет артистов в жанре «{active?.name ?? genre}».</p>
                  <button onClick={() => setGenre(null)} className="mt-2 text-accent-ink hover:underline">
                    Показать все жанры
                  </button>
                </>
              ) : (
                // No genre chosen, so it is the time machine that hides everyone.
                <p>К выбранному году в этом городе ещё не было артистов с известной датой начала.</p>
              )}
            </div>
          )}
          {total > 0 && filtered.length === 0 && (
            <div className="p-2 text-sm text-ink-2">
              <p>Под эти фильтры никто не подходит.</p>
              <button onClick={() => setFilters(NO_FILTERS)} className="mt-2 text-accent-ink hover:underline">
                Сбросить фильтры
              </button>
            </div>
          )}
          {/* The key starts the list from the first page when the city or a filter changes. */}
          <ArtistList key={`${cityId}-${genre}-${JSON.stringify(filters)}`} artists={list} genres={genres} onOpen={open} />
        </div>
        </>
        )}
      </aside>
    </Window>
  )
}

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: (readonly [string, string])[]
  onChange: (value: string) => void
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 w-full min-w-0 rounded-lg border border-line bg-raised px-2 text-xs text-ink outline-none focus:border-accent"
    >
      {options.map(([v, text]) => (
        <option key={v} value={v} className="bg-surface-solid">
          {text}
        </option>
      ))}
    </select>
  )
}

function ArtistList({
  artists,
  genres,
  onOpen,
}: {
  artists: Artist[]
  genres: Genre[]
  onOpen: (artist: Artist) => void
}) {
  const [shown, setShown] = useState(PAGE)
  return (
    <>
      {artists.slice(0, shown).map((artist) => (
        <ArtistCard key={artist.id} artist={artist} genres={genres} onOpen={() => onOpen(artist)} />
      ))}
      {artists.length > shown && (
        <button
          onClick={() => setShown(shown + PAGE)}
          className="rounded-lg border border-line py-2 text-sm text-ink-2 hover:bg-raised"
        >
          Показать ещё ({artists.length - shown})
        </button>
      )}
    </>
  )
}
