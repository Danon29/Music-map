import { useAssistantStore } from './assistantStore'

/** The button in the sidebar header that opens and closes the assistant window. */
export default function AssistantToggle() {
  const open = useAssistantStore((s) => s.open)
  const setOpen = useAssistantStore((s) => s.setOpen)

  return (
    <button
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      title={open ? 'Закрыть ассистента' : 'Спросить ассистента о карте или попросить собрать тур'}
      className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs leading-4 font-medium ${
        open
          ? 'border-accent bg-accent-soft text-accent-ink hover:bg-accent-soft-2'
          : 'border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink'
      }`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 4H4v12h4v4l5-4h7V4Z" />
        <path d="M8.5 10h.01M12 10h.01M15.5 10h.01" />
      </svg>
      Ассистент
    </button>
  )
}
