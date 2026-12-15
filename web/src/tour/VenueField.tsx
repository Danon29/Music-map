import { useId, useState, type KeyboardEvent } from 'react'
import type { Venue } from '../api'
import { VENUE_KINDS } from './venueKinds'

/**
 * The venue of a tour stop: a text field with the city's venues offered
 * under it. Any text is allowed, since the right place may not be in
 * OpenStreetMap. The list is the page's own, not the browser's <datalist>:
 * that one cannot be styled and opens outside the window.
 *
 * It renders two cells of the stop's two-column grid: the field, and, while
 * the field is in use, the list across both columns. The list sits in the
 * flow of the card, so the scrolling window never cuts it off.
 */
export default function VenueField({
  value,
  venues,
  inputClassName,
  onChange,
}: {
  value: string
  venues: Venue[]
  inputClassName: string
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  // The option the arrow keys are on; -1 when none.
  const [active, setActive] = useState(-1)
  const listId = useId()

  const typed = value.trim().toLowerCase()
  // An exact name means the choice is made: show everything again, not a list of one.
  const exact = venues.some((v) => v.name.toLowerCase() === typed)
  const shown = typed && !exact ? venues.filter((v) => v.name.toLowerCase().includes(typed)) : venues
  const expanded = open && venues.length > 0

  const pick = (venue: Venue) => {
    onChange(venue.name)
    setOpen(false)
    setActive(-1)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (venues.length === 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      if (shown.length === 0) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (i + step + shown.length) % shown.length)
    } else if (e.key === 'Enter' && expanded && active >= 0 && shown[active]) {
      e.preventDefault()
      pick(shown[active])
    } else if (e.key === 'Escape' && expanded) {
      e.preventDefault()
      setOpen(false)
      setActive(-1)
    }
  }

  return (
    <>
      <label className="flex flex-col gap-0.5 text-[11px] text-ink-3">
        Площадка
        <input
          type="text"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          value={value}
          maxLength={120}
          placeholder={venues.length > 0 ? 'Выберите или впишите' : undefined}
          onChange={(e) => {
            onChange(e.target.value)
            setOpen(true)
            setActive(-1)
          }}
          onFocus={() => setOpen(true)}
          // A click on a field that already has the focus opens the list again after a choice.
          onClick={() => setOpen(true)}
          // A click on an option must land before the list goes away.
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          className={inputClassName}
        />
      </label>
      {expanded && (
        <div className="col-span-2 overflow-hidden rounded-lg border border-line-strong bg-surface-solid">
          <ul id={listId} role="listbox" aria-label="Площадки города" className="scroll-thin max-h-44 overflow-y-auto py-1">
            {shown.map((v, i) => (
              <li
                key={v.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={v.name === value}
                // Mouse down, not click: the field keeps the focus, so no blur closes the list first.
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(v)
                }}
                onMouseEnter={() => setActive(i)}
                className={`flex cursor-pointer items-baseline gap-2 px-2.5 py-1.5 text-xs ${
                  i === active ? 'bg-raised-2' : ''
                } ${v.name === value ? 'text-accent-ink' : 'text-ink'}`}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{v.name}</span>
                <span className="shrink-0 text-[11px] text-ink-3">{VENUE_KINDS[v.kind] ?? v.kind}</span>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="px-2.5 py-1.5 text-xs text-ink-3">
                В списке такой нет. Название останется таким, как вы вписали.
              </li>
            )}
          </ul>
        </div>
      )}
    </>
  )
}
