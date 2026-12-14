import { useSyncExternalStore, type ReactNode } from 'react'
import { Rnd } from 'react-rnd'

type Frame = { x: number; y: number; width: number | string; height: number | string }

// Where the user left each window, so it reopens in the same place.
const saved = new Map<string, Frame>()

const desktopQuery = window.matchMedia('(min-width: 640px)')

function useIsDesktop() {
  return useSyncExternalStore(
    (onChange) => {
      desktopQuery.addEventListener('change', onChange)
      return () => desktopQuery.removeEventListener('change', onChange)
    },
    () => desktopQuery.matches,
  )
}

/**
 * A floating panel. On a wide screen it can be dragged by the element with
 * the class "window-drag" and resized by its edges; on a phone it is a fixed
 * block laid out by the parent.
 */
export default function Window({
  id,
  initial,
  minWidth = 280,
  minHeight = 180,
  mobileClassName = '',
  children,
}: {
  id: string
  /** Position and size on first open. */
  initial: () => Frame
  minWidth?: number
  minHeight?: number
  mobileClassName?: string
  children: ReactNode
}) {
  const desktop = useIsDesktop()
  if (!desktop) return <div className={`pointer-events-auto ${mobileClassName}`}>{children}</div>

  const start = saved.get(id) ?? initial()
  return (
    <Rnd
      default={start}
      bounds="parent"
      minWidth={minWidth}
      maxWidth={760}
      minHeight={minHeight}
      dragHandleClassName="window-drag"
      cancel="input, select, button, a"
      className="pointer-events-auto"
      resizeHandleClasses={{ bottomRight: 'window-grip' }}
      onDragStop={(_, d) => {
        saved.set(id, { ...(saved.get(id) ?? start), x: d.x, y: d.y })
      }}
      onResizeStop={(_, __, el, ___, position) => {
        saved.set(id, { ...position, width: el.offsetWidth, height: el.offsetHeight })
      }}
    >
      {children}
    </Rnd>
  )
}
