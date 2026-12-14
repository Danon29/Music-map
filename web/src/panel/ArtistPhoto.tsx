import { useState } from 'react'
import type { Artist } from '../api'

/** The artist's photo, or the first letter of the name when there is none. */
export default function ArtistPhoto({ artist, className }: { artist: Artist; className: string }) {
  const [failed, setFailed] = useState(false)
  if (artist.image_url && !failed) {
    return (
      <img
        src={artist.image_url}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={`rounded-lg object-cover ${className}`}
      />
    )
  }
  return (
    <div className={`flex items-center justify-center rounded-lg bg-raised-2 font-semibold text-ink-2 ${className}`}>
      {artist.name.slice(0, 1).toUpperCase()}
    </div>
  )
}
