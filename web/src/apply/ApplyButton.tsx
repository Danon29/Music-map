import { useApplyStore } from './applyStore'

/**
 * The way into the application form: a strip pinned to the bottom edge of
 * the sidebar. The sidebar is longer than most screens, and a button at the
 * end of its content would only be found by scrolling; pinned, it is always
 * in view without pushing the filters down. The negative margins cancel the
 * sidebar's own padding, so the strip runs from edge to edge. On a phone the
 * sidebar does not scroll, and the strip simply ends it.
 */
export default function ApplyButton() {
  const open = useApplyStore((s) => s.open)
  const setOpen = useApplyStore((s) => s.setOpen)

  return (
    <div className="sticky bottom-0 z-10 -mx-4 -mb-4 flex items-center justify-between gap-3 rounded-b-2xl border-t border-line bg-surface-solid px-4 py-3 sm:-bottom-4">
      <p className="text-xs leading-snug text-ink-2">
        Вас нет на карте?
        <span className="block text-ink-3">Заявка появится после проверки.</span>
      </p>
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-accent bg-accent-soft px-3 text-sm font-medium text-accent-ink hover:bg-accent-soft-2"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        Добавить группу
      </button>
    </div>
  )
}
