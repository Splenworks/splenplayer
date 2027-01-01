import React, { useLayoutEffect, useRef } from "react"
import { twMerge } from "tailwind-merge"

export interface MenuItem {
  key: string
  label: string
  /** Shown in front of the label. */
  prefix?: string
  /** Shown at the end of the row. */
  detail?: string
}

interface MenuListProps {
  items: MenuItem[]
  selectedIndex: number
  onSelect: (index: number) => void
  isOpen: boolean
  direction?: "up" | "down"
}

const MenuList: React.FC<MenuListProps> = ({
  items,
  selectedIndex,
  onSelect,
  isOpen,
  direction = "down",
}) => {
  const listRef = useRef<HTMLDivElement>(null)
  const wasOpenRef = useRef(false)

  useLayoutEffect(() => {
    const justOpened = isOpen && !wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!justOpened) return

    const list = listRef.current
    const item = list?.children[selectedIndex] as HTMLElement | undefined
    if (!list || !item) return

    list.scrollTop = item.offsetTop + item.offsetHeight / 2 - list.clientHeight / 2
  }, [isOpen, selectedIndex])

  const gap = direction === "down" ? "pt-2" : "pb-2"
  return (
    <div
      className={twMerge(
        "overflow-hidden transition-all duration-300 ease-in-out",
        isOpen
          ? `max-h-60 ${gap} pointer-events-auto opacity-100`
          : "pointer-events-none max-h-0 opacity-0",
      )}
    >
      <div
        ref={listRef}
        className="relative max-h-56 overflow-y-auto rounded-xl border border-white/10 bg-zinc-900/50 p-2 backdrop-blur-md"
      >
        {items.map(({ key, label, prefix, detail }, index) => (
          <button
            key={key}
            tabIndex={-1}
            className={twMerge(
              "mb-1 flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left text-white/85 transition-colors duration-200 ease-in-out last:mb-0 hover:bg-zinc-500/30 focus:outline-hidden",
              index === selectedIndex && "bg-zinc-500/50 text-white",
            )}
            onClick={() => {
              if (isOpen) onSelect(index)
            }}
            onKeyDown={(e) => {
              e.preventDefault()
            }}
          >
            {prefix && <span className="shrink-0 text-xs text-zinc-300">{prefix}</span>}
            <span className="truncate text-sm font-medium">{label}</span>
            {detail && <span className="ml-auto shrink-0 text-xs text-zinc-300">{detail}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

export default MenuList
