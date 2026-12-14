import { useWindowState } from './windowState'

/**
 * Folds a window down to its header and back. It goes into the window's
 * <header>; the Window component hides everything else while folded.
 */
export default function CollapseButton({ id, className = '' }: { id: string; className?: string }) {
  const collapsed = useWindowState((s) => s.collapsed[id] ?? false)
  const toggle = useWindowState((s) => s.toggle)
  return (
    <button
      onClick={() => toggle(id)}
      aria-expanded={!collapsed}
      aria-label={collapsed ? 'Развернуть окно' : 'Свернуть окно'}
      title={collapsed ? 'Развернуть' : 'Свернуть'}
      className={`shrink-0 rounded-lg p-2 text-ink-2 -outline-offset-2 hover:bg-raised-2 hover:text-ink ${className}`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={collapsed ? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6'} />
      </svg>
    </button>
  )
}
