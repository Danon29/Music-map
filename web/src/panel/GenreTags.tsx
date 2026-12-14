import type { Genre } from '../api'

/** The genres of an artist as small tags with the genre colour. */
export default function GenreTags({ slugs, genres }: { slugs: string[]; genres: Genre[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {slugs.map((slug) => {
        const g = genres.find((x) => x.slug === slug)
        return (
          <span key={slug} className="flex items-center gap-1 rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink-2">
            <span
              className="h-1.5 w-1.5 rounded-full ring-1 ring-line-strong"
              style={{ background: g?.color ?? '#64748b' }}
            />
            {g?.name ?? slug}
          </span>
        )
      })}
    </div>
  )
}
