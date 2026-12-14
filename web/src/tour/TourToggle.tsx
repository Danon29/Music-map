import { useTourStore } from './tourStore'

/** The button in the sidebar header that turns tour mode on and off. */
export default function TourToggle() {
  const active = useTourStore((s) => s.active)
  const setActive = useTourStore((s) => s.setActive)
  const count = useTourStore((s) => s.stops.length)

  return (
    <button
      onClick={() => setActive(!active)}
      aria-pressed={active}
      title={active ? 'Выйти из режима тура' : 'Спланировать тур: маршрут по городам и местные группы на разогрев'}
      // ml-auto keeps the button next to the theme button, not in the middle of the header.
      className={`ml-auto flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs leading-4 font-medium ${
        active
          ? 'border-accent bg-accent-soft text-accent-ink hover:bg-accent-soft-2'
          : 'border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink'
      }`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="6" cy="19" r="2" />
        <circle cx="18" cy="5" r="2" />
        <path d="M8 19h6.5a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7H16" />
      </svg>
      Тур
      {/* A route kept from before reminds of itself while the mode is off. */}
      {!active && count > 0 && <span className="text-ink-3 tabular-nums">{count}</span>}
    </button>
  )
}
