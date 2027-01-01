import { parse as srtVttParse } from "@plussub/srt-vtt-parser"
import { type PropsWithChildren, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { type ParseResult, parse as samiParse } from "sami-parser"
import { SubtitleContext } from "../contexts/SubtitleContext"
import type { LoadedSubtitles } from "../types/LoadedSubtitles"
import type { MediaFile } from "../types/MediaFiles"
import { extractMkvSubtitles } from "../utils/mkvSubtitles"

async function parseSubtitleFile(file: File): Promise<ParseResult> {
  const content = await file.text()
  const fileName = file.name.toLowerCase()
  if (fileName.endsWith(".srt") || fileName.endsWith(".vtt")) {
    return srtVttParse(content).entries.map((entry) => ({
      startTime: entry.from,
      endTime: entry.to,
      languages: { x: entry.text },
    }))
  }
  return samiParse(content)?.result || []
}

const NO_SUBTITLES: LoadedSubtitles = { subtitles: [], tracks: [] }

async function loadSubtitlesForMedia(
  media: MediaFile,
  signal: AbortSignal,
  onProgress: (result: LoadedSubtitles) => void,
): Promise<LoadedSubtitles> {
  if (media.subtitleFile) {
    return { subtitles: await parseSubtitleFile(media.subtitleFile), tracks: [] }
  }
  if (media.source === "file" && media.file.name.toLowerCase().endsWith(".mkv")) {
    return extractMkvSubtitles(media.file, signal, onProgress)
  }
  return NO_SUBTITLES
}

interface SubtitleProviderProps {
  mediaFiles: MediaFile[]
  currentIndex: number
  videoFileHash: string
}

export const SubtitleProvider: React.FC<PropsWithChildren<SubtitleProviderProps>> = ({
  mediaFiles,
  currentIndex,
  videoFileHash,
  children,
}) => {
  const currentMedia = mediaFiles[currentIndex] || null
  const [{ subtitles, tracks }, setSubtitles] = useState(NO_SUBTITLES)
  const loadingRef = useRef<AbortController | null>(null)
  const [showSubtitle, setShowSubtitle] = useState(true)
  const [preferredSubtitleTrack, setPreferredSubtitleTrack] = useState<string | null>(null)
  const [subtitleOffsetState, setSubtitleOffsetState] = useState<{
    storageKey: string
    offsetMs: number
  } | null>(null)

  const subtitleSyncDelayStorageKey = `${videoFileHash}-subtitle-sync-delay`

  const subtitleOffsetMs = useMemo(() => {
    if (mediaFiles.length === 0) return 0
    if (subtitleOffsetState?.storageKey === subtitleSyncDelayStorageKey) {
      return subtitleOffsetState.offsetMs
    }
    const saved = localStorage.getItem(subtitleSyncDelayStorageKey)
    const parsed = Number(saved)
    return saved !== null && Number.isFinite(parsed) ? parsed : 0
  }, [mediaFiles.length, subtitleOffsetState, subtitleSyncDelayStorageKey])

  const setSubtitleOffsetMs = useCallback(
    (value: number | ((prevValue: number) => number)) => {
      if (mediaFiles.length === 0) return
      const next = typeof value === "function" ? value(subtitleOffsetMs) : value
      setSubtitleOffsetState({ storageKey: subtitleSyncDelayStorageKey, offsetMs: next })
      if (next === 0) {
        localStorage.removeItem(subtitleSyncDelayStorageKey)
      } else {
        localStorage.setItem(subtitleSyncDelayStorageKey, String(next))
      }
    },
    [mediaFiles.length, subtitleOffsetMs, subtitleSyncDelayStorageKey],
  )

  const activeSubtitles = useMemo(() => {
    return currentMedia ? subtitles : []
  }, [currentMedia, subtitles])

  const subtitleTracks = useMemo(() => {
    const ids = new Set<string>()
    activeSubtitles.forEach((subtitle) => {
      Object.entries(subtitle.languages).forEach(([track, text]) => {
        if (text.trim().length > 0) ids.add(track)
      })
    })
    if (tracks.length > 0) return tracks.filter(({ id }) => ids.has(id))
    // Subtitle files only have a language code for each track, if anything.
    return Array.from(ids, (id) => ({ id, language: id, title: null }))
  }, [activeSubtitles, tracks])

  const selectedSubtitleTrack = useMemo(() => {
    if (subtitleTracks.length === 0) return null
    const ids = subtitleTracks.map(({ id }) => id)
    if (preferredSubtitleTrack && ids.includes(preferredSubtitleTrack)) {
      return preferredSubtitleTrack
    }
    return ids.find((id) => id === "und") || ids.find((id) => id.startsWith("en")) || ids[0]
  }, [preferredSubtitleTrack, subtitleTracks])

  useEffect(() => {
    if (!currentMedia) {
      return
    }
    const controller = new AbortController()
    loadingRef.current = controller
    const showSubtitles = (result: LoadedSubtitles) => {
      if (!controller.signal.aborted) setSubtitles(result)
    }
    loadSubtitlesForMedia(currentMedia, controller.signal, showSubtitles)
      .then(showSubtitles)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.error("Failed to load subtitles:", error)
          setSubtitles(NO_SUBTITLES)
        }
      })
    return () => {
      controller.abort()
      // Reading the next file can take a while, and these don't belong to it.
      setSubtitles(NO_SUBTITLES)
    }
  }, [currentMedia])

  const loadSubtitleFile = useCallback(async (file: File) => {
    // The built-in subtitles could still be loading, and would replace these.
    loadingRef.current?.abort()
    try {
      setSubtitles({ subtitles: await parseSubtitleFile(file), tracks: [] })
    } catch (error) {
      console.error("Failed to parse subtitle file:", error)
      setSubtitles(NO_SUBTITLES)
    }
  }, [])

  return (
    <SubtitleContext.Provider
      value={{
        subtitles: activeSubtitles,
        loadSubtitleFile,
        subtitleTracks,
        selectedSubtitleTrack,
        setSelectedSubtitleTrack: setPreferredSubtitleTrack,
        subtitleOffsetMs,
        setSubtitleOffsetMs,
        showSubtitle,
        setShowSubtitle,
        hasSubtitles: subtitleTracks.length > 0,
      }}
    >
      {children}
    </SubtitleContext.Provider>
  )
}
