import type { Artist, Genre } from '../api'
import SupportBadge from '../apply/SupportBadge'
import ArtistLinks from './ArtistLinks'
import ArtistPhoto from './ArtistPhoto'
import { AgentFootnote, AgentMark } from './ForeignAgent'
import GenreTags from './GenreTags'

export default function ArtistCard({
  artist,
  genres,
  highlighted,
  onOpen,
}: {
  artist: Artist
  genres: Genre[]
  highlighted?: boolean
  /** Opens the artist's own page. */
  onOpen: () => void
}) {
  return (
    <article
      className={`rounded-xl border p-3 ${highlighted ? 'border-accent bg-accent-soft' : 'border-line bg-raised'}`}
    >
      <div className="flex gap-3">
        <button onClick={onOpen} aria-label={`Открыть страницу: ${artist.name}`} className="shrink-0 rounded-lg">
          <ArtistPhoto artist={artist} className="h-14 w-14 text-xl" />
        </button>
        <div className="min-w-0 flex-1">
          <h3 className="flex gap-0.5 font-medium text-ink">
            <button onClick={onOpen} className="max-w-full truncate rounded text-left hover:text-accent-ink hover:underline">
              {artist.name}
            </button>
            <AgentMark artist={artist} />
          </h3>
          <p className="text-xs text-ink-3">{artist.wikidata_id
              ? artist.kind === 'group'
                ? 'Группа · основана здесь'
                : 'Исполнитель · родом отсюда'
              : // Came through the application form: the city is where they are now.
                artist.kind === 'group'
                ? 'Группа · работает здесь'
                : 'Исполнитель · живёт здесь'}{artist.year ? (artist.kind === 'group' ? ` · с ${artist.year}` : ` · на сцене с ${artist.year}`) : ''}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <GenreTags slugs={artist.genres} genres={genres} />
            <SupportBadge artist={artist} />
          </div>
        </div>
      </div>

      {artist.description && <p className="mt-2 text-sm text-ink-2">{artist.description}</p>}

      <ArtistLinks artist={artist} />
      <AgentFootnote artists={[artist]} className="mt-2" />
      <button onClick={onOpen} className="mt-3 text-xs font-medium text-accent-ink hover:underline">
        Послушать и узнать больше
      </button>
    </article>
  )
}
