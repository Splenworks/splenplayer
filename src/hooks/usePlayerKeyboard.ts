import { useEffect, useRef, type RefObject } from "react"
import type { PlayableMedia } from "../types/PlayableMedia"
import { SUBTITLE_OFFSET_STEP_MS } from "../utils/subtitleOffset"
import { useFullScreen } from "./useFullScreen"

const isSubtitleOffsetIncreaseKey = (event: KeyboardEvent) => {
  return (
    event.key === "+" ||
    event.key === "=" ||
    event.code === "NumpadAdd" ||
    (event.code === "Equal" && event.shiftKey)
  )
}

const isSubtitleOffsetDecreaseKey = (event: KeyboardEvent) => {
  return event.key === "-" || event.key === "_" || event.code === "NumpadSubtract"
}

interface UsePlayerKeyboardOptions {
  videoRef: RefObject<PlayableMedia | null>
  exit: () => void
  togglePlayPause: () => void
  goToNextMedia: () => boolean
  goToPreviousMedia: () => boolean
  hasSubtitles: boolean
  toggleShowSubtitle: () => void
  changeSubtitleOffsetBy: (deltaMs: number) => void
  subtitleOffsetMs: number
  volume: string
  handleVolumeChange: (value: string) => void
  onRevealControls: (options?: { expandVolume?: boolean }) => void
}

export function usePlayerKeyboard({
  videoRef,
  exit,
  togglePlayPause,
  goToNextMedia,
  goToPreviousMedia,
  hasSubtitles,
  toggleShowSubtitle,
  changeSubtitleOffsetBy,
  subtitleOffsetMs,
  volume,
  handleVolumeChange,
  onRevealControls,
}: UsePlayerKeyboardOptions) {
  const { isFullScreen, toggleFullScreen } = useFullScreen()
  const subtitleOffsetRef = useRef(subtitleOffsetMs)

  useEffect(() => {
    subtitleOffsetRef.current = subtitleOffsetMs
  }, [subtitleOffsetMs])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const video = videoRef.current
      if (!video) return
      if (event.key === "Escape" && !isFullScreen) {
        exit()
      } else if (event.key === "ArrowLeft") {
        video.currentTime -= 5
        onRevealControls()
      } else if (event.key === "ArrowRight") {
        video.currentTime += 5
        onRevealControls()
      } else if (event.key === "ArrowUp") {
        event.preventDefault()
        handleVolumeChange(String(Math.round(Math.min(1, Number(volume) + 0.1) * 10) / 10))
        onRevealControls({ expandVolume: true })
      } else if (event.key === "ArrowDown") {
        event.preventDefault()
        handleVolumeChange(String(Math.round(Math.max(0, Number(volume) - 0.1) * 10) / 10))
        onRevealControls({ expandVolume: true })
      } else if (event.key === " " || event.key === "k" || event.key === "K") {
        event.preventDefault()
        togglePlayPause()
      } else if (event.key === "f") {
        toggleFullScreen()
      } else if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "n" || event.key === "N")) {
        event.preventDefault()
        if (goToNextMedia()) onRevealControls()
      } else if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "p" || event.key === "P")) {
        event.preventDefault()
        if (goToPreviousMedia()) onRevealControls()
      } else if ((event.key === "m" || event.key === "M") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        handleVolumeChange(volume === "0" ? "0.5" : "0")
        onRevealControls({ expandVolume: true })
      } else if (hasSubtitles && (event.key === "c" || event.key === "C") && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault()
        toggleShowSubtitle()
        onRevealControls()
      } else if (hasSubtitles && !event.metaKey && !event.ctrlKey && !event.altKey && isSubtitleOffsetIncreaseKey(event)) {
        event.preventDefault()
        changeSubtitleOffsetBy(SUBTITLE_OFFSET_STEP_MS)
      } else if (hasSubtitles && !event.metaKey && !event.ctrlKey && !event.altKey && isSubtitleOffsetDecreaseKey(event)) {
        event.preventDefault()
        changeSubtitleOffsetBy(-SUBTITLE_OFFSET_STEP_MS)
      } else if (hasSubtitles && !event.metaKey && !event.ctrlKey && !event.altKey && event.key === "0") {
        event.preventDefault()
        changeSubtitleOffsetBy(-subtitleOffsetRef.current)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [videoRef, exit, isFullScreen, toggleFullScreen, togglePlayPause, goToNextMedia, goToPreviousMedia, hasSubtitles, toggleShowSubtitle, changeSubtitleOffsetBy, volume, handleVolumeChange, onRevealControls])
}
