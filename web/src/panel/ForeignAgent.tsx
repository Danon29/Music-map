import type { Artist } from '../api'

const STANDARD_NOTE = 'Внесён Минюстом России в реестр иностранных агентов.'

/** The asterisk after the name of an artist listed as a foreign agent. */
export function AgentMark({ artist }: { artist: Artist }) {
  if (!artist.foreign_agent) return null
  return (
    <span className="text-ink-2" title={artist.legal_note || STANDARD_NOTE}>
      *
    </span>
  )
}

/**
 * The footnotes for the asterisks among the given artists: the standard text
 * once, and every special text (a group whose member is listed) once.
 */
export function AgentFootnote({ artists, className = '' }: { artists: Artist[]; className?: string }) {
  const marked = artists.filter((a) => a.foreign_agent)
  if (marked.length === 0) return null
  const notes = [...new Set(marked.map((a) => a.legal_note || STANDARD_NOTE))]
  return (
    <div className={`text-[11px] leading-snug text-ink-3 ${className}`}>
      {notes.map((note) => (
        <p key={note}>* {note}</p>
      ))}
    </div>
  )
}
