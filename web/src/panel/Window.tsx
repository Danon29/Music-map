import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Rnd } from 'react-rnd'
import { useWindowState } from './windowState'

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
 * A floating panel. On a wide screen it can be resized by its edges and,
 * unless `draggable` is off, dragged by the element with the class
 * "window-drag"; on a phone it is a fixed block laid out by the parent.
 *
 * A window folds down to its header with a CollapseButton placed in that
 * header. The content must be an <aside> whose first child is the <header>:
 * while folded, everything else in the <aside> is hidden (see index.css).
 */
export default function Window({
  id,
  initial,
  minWidth = 280,
  minHeight = 180,
  draggable = true,
  mobileClassName = '',
  children,
}: {
  id: string
  /** Position and size on first open. */
  initial: () => Frame
  minWidth?: number
  minHeight?: number
  /** False pins the window in place; it can still be resized. */
  draggable?: boolean
  mobileClassName?: string
  children: ReactNode
}) {
  const desktop = useIsDesktop()
  const collapsed = useWindowState((s) => s.collapsed[id] ?? false)
  const [frame, setFrame] = useState<Frame>(() => saved.get(id) ?? initial())

  if (!desktop) {
    return (
      // A folded sheet gives its height back to the map.
      <div data-collapsed={collapsed} className={`pointer-events-auto ${mobileClassName} ${collapsed ? '!h-auto' : ''}`}>
        {children}
      </div>
    )
  }

  const update = (next: Frame) => {
    saved.set(id, next)
    setFrame(next)
  }
  return (
    <Rnd
      // While folded the height follows the header; the stored height comes back on unfolding.
      size={{ width: frame.width, height: collapsed ? 'auto' : frame.height }}
      position={{ x: frame.x, y: frame.y }}
      bounds="parent"
      minWidth={minWidth}
      maxWidth={760}
      minHeight={collapsed ? 0 : minHeight}
      disableDragging={!draggable}
      dragHandleClassName="window-drag"
      cancel="input, select, button, a"
      className="pointer-events-auto"
      // Folded, only the width can change: there is no content to make room for.
      enableResizing={
        collapsed
          ? { left: true, right: true, top: false, bottom: false, topLeft: false, topRight: false, bottomLeft: false, bottomRight: false }
          : true
      }
      resizeHandleClasses={collapsed ? undefined : { bottomRight: 'window-grip' }}
      onDragStop={(_, d) => update({ ...frame, x: d.x, y: d.y })}
      onResizeStop={(_, __, el, ___, position) =>
        update({ ...position, width: el.offsetWidth, height: collapsed ? frame.height : el.offsetHeight })
      }
    >
      <div data-collapsed={collapsed} className="h-full">
        {children}
      </div>
    </Rnd>
  )
}
