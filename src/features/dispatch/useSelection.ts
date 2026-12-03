import { useRef, useState } from 'react'

/** The selected row of a 65/35 screen. Below the two-column breakpoint the summary is scrolled into view. */
export function useSelection() {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const inspector = useRef<HTMLDivElement>(null)
  const select = (id: string) => {
    setSelectedId(id)
    if (!window.matchMedia('(min-width: 80rem)').matches) inspector.current?.scrollIntoView({ block: 'nearest' })
  }
  return { selectedId, select, clear: () => setSelectedId(null), inspector }
}
