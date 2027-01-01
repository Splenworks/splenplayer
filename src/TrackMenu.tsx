import React, { useEffect, useLayoutEffect, useRef, type PropsWithChildren } from "react"
import { useTranslation } from "react-i18next"
import MenuList from "./MenuList"
import type { MediaTrack } from "./types/MediaTrack"
import { getTrackLabels } from "./utils/trackLabels"

// How close the menu gets to the edges of the window.
const WINDOW_MARGIN_PX = 16

export type TrackMenuName = "audio" | "captions"

/** Only one of the menus is open at a time. */
export interface OpenTrackMenuProps {
  openTrackMenu: TrackMenuName | null
  setOpenTrackMenu: (name: TrackMenuName | null) => void
}

interface TrackMenuProps extends OpenTrackMenuProps {
  name: TrackMenuName
  tracks: MediaTrack[]
  selectedTrackId: string | null
  onSelectTrack: (id: string) => void
}

/** Opens a list of tracks above its children, which are the button for it. */
const TrackMenu: React.FC<PropsWithChildren<TrackMenuProps>> = ({
  name,
  openTrackMenu,
  setOpenTrackMenu,
  tracks,
  selectedTrackId,
  onSelectTrack,
  children,
}) => {
  const { t, i18n } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  // A mouse opens the menu by hovering. Fingers can't, so they have to tap.
  const isTouchRef = useRef(false)
  const isOpen = openTrackMenu === name

  // The menu is centered above its button, unless the window is too narrow for that.
  useLayoutEffect(() => {
    const menu = menuRef.current
    const button = containerRef.current?.getBoundingClientRect()
    if (!isOpen || !menu || !button) return
    const centered = button.left + (button.width - menu.offsetWidth) / 2
    const rightmost = window.innerWidth - WINDOW_MARGIN_PX - menu.offsetWidth
    const left = Math.max(Math.min(centered, rightmost), WINDOW_MARGIN_PX)
    menu.style.left = `${left - button.left}px`
  }, [isOpen, tracks])

  useEffect(() => {
    if (!isOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpenTrackMenu(null)
    }
    document.addEventListener("pointerdown", handlePointerDown)
    return () => document.removeEventListener("pointerdown", handlePointerDown)
  }, [isOpen, setOpenTrackMenu])

  // The next file may not need this menu, and then nothing else would close it.
  useEffect(() => () => setOpenTrackMenu(null), [setOpenTrackMenu])

  return (
    <div
      ref={containerRef}
      className="relative"
      onPointerDown={(event) => {
        isTouchRef.current = event.pointerType !== "mouse"
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setOpenTrackMenu(name)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setOpenTrackMenu(null)
      }}
    >
      <div
        onClick={() => {
          if (isTouchRef.current) setOpenTrackMenu(isOpen ? null : name)
        }}
      >
        {children}
      </div>
      <div
        ref={menuRef}
        className="pointer-events-none absolute bottom-full z-20 w-max max-w-[min(22rem,calc(100vw-2rem))]"
      >
        <MenuList
          items={getTrackLabels(tracks, i18n.resolvedLanguage ?? "en", t).map(
            ({ name, detail }, index) => ({ key: tracks[index].id, label: name, detail }),
          )}
          selectedIndex={tracks.findIndex((track) => track.id === selectedTrackId)}
          onSelect={(index) => {
            onSelectTrack(tracks[index].id)
            if (isTouchRef.current) setOpenTrackMenu(null)
          }}
          isOpen={isOpen}
          direction="up"
        />
      </div>
    </div>
  )
}

export default TrackMenu
