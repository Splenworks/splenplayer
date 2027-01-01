import { type PropsWithChildren, useCallback, useEffect, useState } from "react"
import type React from "react"
import { PlaybackContext } from "../contexts/PlaybackContext"
import type { AudioTrackSelection } from "../types/MediaTrack"
import type { PlayableMedia } from "../types/PlayableMedia"

interface PlaybackProviderProps {
  videoRef: React.RefObject<PlayableMedia | null>
  /** Changes when videoRef gets another element, which needs the settings again. */
  mediaElementKey: string
  isPaused: boolean
  setIsPaused: React.Dispatch<React.SetStateAction<boolean>>
  isAudio: boolean
  isPlaySpeedSupported: boolean
  audioTrackSelection: AudioTrackSelection | null
  currentTime: string
  totalTime: string
  seekValue: string
  duration: number
}

export const PlaybackProvider: React.FC<PropsWithChildren<PlaybackProviderProps>> = ({
  videoRef,
  mediaElementKey,
  isPaused,
  setIsPaused,
  isAudio,
  isPlaySpeedSupported,
  audioTrackSelection,
  currentTime,
  totalTime,
  seekValue,
  duration,
  children,
}) => {
  const [volume, setVolume] = useState(localStorage.getItem("volume") || "0.5")
  const [playSpeed, setPlaySpeed] = useState(1)

  useEffect(() => {
    const video = videoRef.current
    if (video) {
      video.volume = Number(volume)
    }
    // isPlaySpeedSupported changes when another player takes over, which needs the volume too.
  }, [volume, videoRef, mediaElementKey, isPlaySpeedSupported])

  useEffect(() => {
    const video = videoRef.current
    if (video?.playbackRate !== undefined) {
      video.playbackRate = playSpeed
      // Without this, the next file would start at normal speed.
      video.defaultPlaybackRate = playSpeed
    }
  }, [playSpeed, videoRef, mediaElementKey, isPlaySpeedSupported])

  const togglePlayPause = useCallback(() => {
    const video = videoRef.current
    if (video) {
      if (video.paused || video.ended) {
        video.play().catch(() => setIsPaused(videoRef.current?.paused ?? true))
        setIsPaused(false)
      } else {
        video.pause()
        setIsPaused(true)
      }
    }
  }, [videoRef, setIsPaused])

  const handleSeek = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const video = videoRef.current
      if (video) {
        video.currentTime = (video.duration / 100) * Number(e.currentTarget.value)
      }
    },
    [videoRef],
  )

  const handleVolumeChange = useCallback(
    (value: string) => {
      const video = videoRef.current
      if (video) {
        setVolume(value)
        video.volume = Number(value)
        localStorage.setItem("volume", value)
      }
    },
    [videoRef],
  )

  const handlePlaybackSpeed = useCallback(
    (speed: number) => {
      const video = videoRef.current
      if (video?.playbackRate !== undefined) {
        setPlaySpeed(speed)
      }
    },
    [videoRef],
  )

  return (
    <PlaybackContext.Provider
      value={{
        videoRef,
        isPaused,
        isAudio,
        currentTime,
        totalTime,
        seekValue,
        duration,
        togglePlayPause,
        handleSeek,
        volume,
        handleVolumeChange,
        isPlaySpeedSupported,
        playSpeed,
        handlePlaybackSpeed,
        audioTracks: audioTrackSelection?.tracks ?? [],
        selectedAudioTrackId: audioTrackSelection?.selectedId ?? null,
        selectAudioTrack: (id) => audioTrackSelection?.select(id),
      }}
    >
      {children}
    </PlaybackContext.Provider>
  )
}
