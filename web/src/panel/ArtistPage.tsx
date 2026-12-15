import { useState } from 'react'
import { useArtistBio, type Artist, type Genre } from '../api'
import SupportBadge from '../apply/SupportBadge'
import ArtistLinks from './ArtistLinks'
import ArtistPhoto from './ArtistPhoto'
import { AgentFootnote, AgentMark } from './ForeignAgent'
import GenreTags from './GenreTags'

type Player = { kind: string; label: string; src: string; height: number; note: string }

/**
 * Embeddable players the artist has, best first. Each service decides what
 * it plays; without an account Yandex Music and Spotify give short previews.
 */
function playersOf(artist: Artist): Player[] {
  const players: Player[] = []
  for (const { kind, url } of artist.links) {
    const id = url.replace(/\/+$/, '').split('/').pop() ?? ''
    if (!id) continue
    if (kind === 'yandex') {
      players.push({
        kind,
        label: 'Яндекс Музыка',
        src: `https://music.yandex.ru/iframe/artist/${id}`,
        height: 360,
        note: 'Популярные треки. Без входа в Яндекс играет отрывок.',
      })
    } else if (kind === 'spotify') {
      players.push({
        kind,
        label: 'Spotify',
        src: `https://open.spotify.com/embed/artist/${id}`,
        // Spotify picks its layout from the exact frame height: 352 is the full
        // track list, 152 a compact card, 80 one row.
        height: 352,
        note: 'Популярные треки. Без входа в Spotify играет отрывок.',
      })
    } else if (kind === 'youtube' && id.startsWith('UC')) {
      // A channel's uploads form a playlist with the same id, "UU" instead of "UC".
      players.push({
        kind,
        label: 'YouTube',
        src: `https://www.youtube.com/embed/videoseries?list=UU${id.slice(2)}`,
        height: 220,
        note: 'Последние видео с канала.',
      })
    }
  }
  const order = ['yandex', 'spotify', 'youtube']
  return players.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
}

export default function ArtistPage({
  artist,
  cityName,
  genres,
  onBack,
}: {
  artist: Artist
  cityName: string
  genres: Genre[]
  onBack: () => void
}) {
  const players = playersOf(artist)
  const [playerKind, setPlayerKind] = useState(players[0]?.kind)
  const player = players.find((p) => p.kind === playerKind)
  const { data: bio, isLoading: bioLoading } = useArtistBio(artist.wikidata_id)

  return (
    <div className="scroll-thin flex flex-1 flex-col gap-4 overflow-y-auto p-4">
      <button onClick={onBack} className="flex items-center gap-1.5 self-start rounded text-sm text-ink-2 hover:text-ink">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        {cityName}
      </button>

      <header className="flex gap-4">
        <ArtistPhoto artist={artist} className="h-24 w-24 shrink-0 text-3xl" />
        <div className="min-w-0 flex-1">
          <h3 className="text-xl leading-tight font-semibold text-balance text-ink">
            {artist.name}
            <AgentMark artist={artist} />
          </h3>
          <p className="mt-1 text-sm text-ink-3">
            {artist.wikidata_id
              ? artist.kind === 'group'
                ? `Группа · место основания: ${cityName}`
                : `Исполнитель · место рождения: ${cityName}`
              : // Came through the application form: the city is where they are now.
                artist.kind === 'group'
                ? `Группа · город: ${cityName}`
                : `Исполнитель · город: ${cityName}`}{artist.year ? (artist.kind === 'group' ? ` · с ${artist.year} года` : ` · на сцене с ${artist.year} года`) : ''}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <GenreTags slugs={artist.genres} genres={genres} />
            <SupportBadge artist={artist} />
          </div>
          <AgentFootnote artists={[artist]} className="mt-2" />
        </div>
      </header>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-ink">Послушать</h4>
          {players.length > 1 && (
            <div className="flex overflow-hidden rounded-lg border border-line text-xs">
              {players.map((p) => (
                <button
                  key={p.kind}
                  onClick={() => setPlayerKind(p.kind)}
                  aria-pressed={p.kind === playerKind}
                  className={`px-2.5 py-1 -outline-offset-2 ${p.kind === playerKind ? 'bg-raised-2 text-ink' : 'text-ink-2 hover:bg-raised'}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {player ? (
          <>
            {/* The border is on the wrapper, not on the frame: a border on the frame
                takes 2px off its height, and the players then pick a smaller
                layout (Spotify) or show a scrollbar. */}
            <div className="overflow-hidden rounded-xl border border-line">
              <iframe
                // A new frame per player: switching must stop the previous one.
                key={player.src}
                src={player.src}
                title={`${player.label}: ${artist.name}`}
                height={player.height}
                loading="lazy"
                allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                // Keeps the frame transparent: a frame whose colour scheme differs
                // from the page gets an opaque white background.
                style={{ colorScheme: 'normal' }}
                className="block w-full border-0"
              />
            </div>
            <p className="mt-1.5 text-xs text-ink-3">
              {player.note} Если плеер не загрузился, откройте артиста по ссылке ниже.
            </p>
          </>
        ) : (
          <p className="rounded-xl border border-line bg-raised p-3 text-sm text-ink-2">
            У этого артиста нет страницы на Яндекс Музыке, Spotify или YouTube, которую можно встроить. Найдите его по
            ссылкам ниже.
          </p>
        )}
        <ArtistLinks artist={artist} />
      </section>

      <section>
        <h4 className="mb-2 text-sm font-semibold text-ink">Об артисте</h4>
        {bioLoading && <p className="text-sm text-ink-3">Загружаем описание…</p>}
        {bio && (
          <>
            <p className="max-w-[70ch] text-sm leading-relaxed text-ink-2">{bio.text}</p>
            <a
              href={bio.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-block text-xs text-accent-ink hover:underline"
            >
              Читать в Википедии
            </a>
          </>
        )}
        {!bioLoading && !bio && (
          <p className="text-sm text-ink-2">{artist.description || 'Подробного описания пока нет.'}</p>
        )}
      </section>
    </div>
  )
}
