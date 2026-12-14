import { create } from 'zustand'

/**
 * Which floating windows are folded down to their header. Kept per window
 * id, so a window that is closed and opened again stays as it was left.
 */
export const useWindowState = create<{
  collapsed: Record<string, boolean>
  toggle: (id: string) => void
}>((set) => ({
  collapsed: {},
  toggle: (id) => set((s) => ({ collapsed: { ...s.collapsed, [id]: !s.collapsed[id] } })),
}))
