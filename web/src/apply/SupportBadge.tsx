import type { Artist } from '../api'

/**
 * Marks an artist who is ready to open for a touring one. A server built
 * before the field existed does not send it, so anything but true is "no".
 */
export default function SupportBadge({ artist }: { artist: Artist }) {
  if (artist.open_to_support !== true) return null
  return (
    <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] whitespace-nowrap text-accent-ink">
      Готовы на разогрев
    </span>
  )
}
