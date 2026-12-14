import type { Artist } from '../api'

const LISTEN: Record<string, string> = {
  yandex: 'Яндекс Музыка',
  spotify: 'Spotify',
  youtube: 'YouTube',
  bandcamp: 'Bandcamp',
}

const CONTACT: Record<string, string> = {
  vk: 'ВКонтакте',
  telegram: 'Telegram',
  site: 'Сайт',
}

/** Where to listen to an artist and how to reach them, as rows of links. */
export default function ArtistLinks({ artist }: { artist: Artist }) {
  const byKind = Object.fromEntries(artist.links.map((l) => [l.kind, l.url]))
  const name = encodeURIComponent(artist.name)

  const listen = Object.keys(LISTEN)
    .filter((kind) => byKind[kind])
    .map((kind) => ({ label: LISTEN[kind], url: byKind[kind] }))
  // No direct link: offer a search on the service instead.
  const search = [
    !byKind.yandex && { label: 'Яндекс Музыке', url: `https://music.yandex.ru/search?text=${name}` },
    !byKind.youtube && { label: 'YouTube', url: `https://www.youtube.com/results?search_query=${name}` },
  ].filter((x) => !!x)
  const contact = Object.keys(CONTACT)
    .filter((kind) => byKind[kind])
    .map((kind) => ({ label: CONTACT[kind], url: byKind[kind] }))

  return (
    <>
      <LinkRow title="Слушать" links={listen} primary />
      <LinkRow title="Найти в" links={search} />
      <LinkRow title="Связаться" links={contact} />
      {artist.contact && <p className="mt-2 text-xs text-ink-2">Контакт: {artist.contact}</p>}
    </>
  )
}

function LinkRow({
  title,
  links,
  primary,
}: {
  title: string
  links: { label: string; url: string }[]
  primary?: boolean
}) {
  if (links.length === 0) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="w-16 shrink-0 text-[11px] text-ink-3">{title}</span>
      {links.map((link) => (
        <a
          key={link.label}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`rounded-md px-2 py-1 text-xs ${
            primary ? 'bg-accent-soft text-accent-ink hover:bg-accent-soft-2' : 'bg-raised text-ink-2 hover:bg-raised-2'
          }`}
        >
          {link.label}
        </a>
      ))}
    </div>
  )
}
