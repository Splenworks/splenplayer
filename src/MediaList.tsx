import React, { useLayoutEffect, useRef } from "react"
import { twMerge } from "tailwind-merge"
import type { MediaFile } from "./types/MediaFiles"
import { getMediaSourceKey } from "./utils/getMediaFiles"

interface MediaListProps {
  mediaFiles: MediaFile[]
  currentIndex: number
  setCurrentIndex: (index: number) => void
  showControls: boolean
  isMediaListHovered: boolean
  onMouseEnter: React.MouseEventHandler<HTMLDivElement>
  onMouseLeave: React.MouseEventHandler<HTMLDivElement>
}

const MediaList: React.FC<MediaListProps> = ({
  mediaFiles,
  currentIndex,
  setCurrentIndex,
  showControls,
  isMediaListHovered,
  onMouseEnter,
  onMouseLeave,
}) => {
  const isOpen = showControls && isMediaListHovered
  const listRef = useRef<HTMLDivElement>(null)
  const wasOpenRef = useRef(false)

  // Keep the current media centered in the list: jump there when the list opens,
  // and scroll smoothly when the current media changes while it is open.
  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen) return

    const list = listRef.current
    const item = list?.children[currentIndex] as HTMLElement | undefined
    if (!list || !item) return

    list.scrollTo({
      top: item.offsetTop + item.offsetHeight / 2 - list.clientHeight / 2,
      behavior: wasOpen ? "smooth" : "instant",
    })
  }, [isOpen, currentIndex])

  return (
    <div
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={twMerge(
        "-ml-2 max-w-2xl overflow-hidden transition-all duration-300 ease-in-out",
        isOpen
          ? "max-h-60 pt-2 opacity-100 pointer-events-auto"
          : "max-h-0 pt-0 opacity-0 pointer-events-none",
      )}
    >
      <div
        ref={listRef}
        className="relative max-h-56 overflow-y-auto rounded-xl border border-white/10 bg-zinc-900/50 p-2 backdrop-blur-md"
      >
        {mediaFiles.map((mediaFile, index) => (
          <button
            key={`${mediaFile.displayName}-${getMediaSourceKey(mediaFile)}-${index}`}
            tabIndex={-1}
            className={twMerge(
              "mb-1 flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left text-white/85 transition-colors duration-200 ease-in-out last:mb-0 hover:bg-zinc-500/30 focus:outline-hidden",
              index === currentIndex && "bg-zinc-500/50 text-white",
            )}
            onClick={() => {
              if (showControls) {
                setCurrentIndex(index)
              }
            }}
            onKeyDown={(e) => {
              e.preventDefault()
            }}
          >
            <span className="shrink-0 text-xs text-zinc-300">
              {(index + 1).toString().padStart(2, "0")}
            </span>
            <span className="truncate text-sm font-medium">{mediaFile.displayName}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export default MediaList
