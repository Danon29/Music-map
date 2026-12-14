import { useEffect, useState } from 'react'
import { useArtistSearch } from '../api'
import { useMapStore } from '../store'
import { AgentFootnote, AgentMark } from './ForeignAgent'

export default function Search() {
  const country = useMapStore((s) => s.country)
  const selectCity = useMapStore((s) => s.selectCity)
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)

  // Wait for a pause in typing before asking the server.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 250)
    return () => clearTimeout(timer)
  }, [text])

  const { data: hits = [], isFetching } = useArtistSearch(country, query)
  const show = open && query.length >= 2

  return (
    <div className="relative">
      <input
        type="search"
        value={text}
        placeholder="Найти артиста или группу"
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        className="w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-ink placeholder:text-ink-3 outline-none focus:border-accent"
      />
      {show && (
        <ul className="scroll-thin absolute inset-x-0 top-full z-10 mt-1 max-h-72 overflow-y-auto rounded-lg border border-line bg-surface-solid py-1 shadow-panel">
          {hits.length === 0 && (
            <li className="px-3 py-2 text-sm text-ink-3">{isFetching ? 'Ищем…' : 'Ничего не найдено'}</li>
          )}
          {hits.map((hit) => (
            <li key={hit.id}>
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  selectCity(hit.city_id, { flyTo: { lon: hit.lon, lat: hit.lat, zoom: 6 }, pinned: hit })
                  setOpen(false)
                  setText('')
                }}
                className="flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-raised"
              >
                <span className="truncate text-ink">
                  {hit.name}
                  <AgentMark artist={hit} />
                </span>
                <span className="shrink-0 text-xs text-ink-3">{hit.city_name}</span>
              </button>
            </li>
          ))}
          <li>
            <AgentFootnote artists={hits} className="border-t border-line px-3 py-1.5" />
          </li>
        </ul>
      )}
    </div>
  )
}
