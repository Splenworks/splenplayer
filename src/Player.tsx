import AudioMotionAnalyzer from "audiomotion-analyzer"
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import AudioOverlay from "./AudioOverlay"
import SubtitleOverlay from "./SubtitleOverlay"
import TranscodingOverlay from "./TranscodingOverlay"
import { PlaybackProvider } from "./providers/PlaybackProvider"
import { SubtitleProvider } from "./providers/SubtitleProvider"
import type { MediaFile } from "./types/MediaFiles"
import type { AudioTrackSelection } from "./types/MediaTrack"
import type { PlayableMedia } from "./types/PlayableMedia"
import { getMediaSourceKey } from "./utils/getMediaFiles"
import { hashCode } from "./utils/hashCode"
import { formatTime } from "./utils/number"
import type { TranscodeStatus } from "./utils/mediaTranscoder"
import VideoControls from "./VideoControls"
import VideoPlayer from "./VideoPlayer"

interface PlayerProps {
  mediaFiles: MediaFile[]
  currentIndex: number
  setCurrentIndex: (index: number) => void
  exit: () => void
  setMedia: (files: MediaFile[]) => void
}

const Player: React.FC<PlayerProps> = ({ mediaFiles, currentIndex, setCurrentIndex, exit, setMedia }) => {
  const videoRef = useRef<PlayableMedia | null>(null)
  const analyzer = useRef<AudioMotionAnalyzer | null>(null)
  const analyzerContainer = useRef<HTMLDivElement | null>(null)
  const [currentTime, setCurrentTime] = useState("00:00")
  const [totalTime, setTotalTime] = useState("00:00")
  const [seekValue, setSeekValue] = useState("0")
  const [currentTimeMs, setCurrentTimeMs] = useState(0)
  const [duration, setDuration] = useState(0)
  const [videoRatio, setVideoRatio] = useState(0)
  const [showControls, setShowControls] = useState(false)
  const [isPaused, setIsPaused] = useState(true)
  const [isPlaySpeedSupported, setIsPlaySpeedSupported] = useState(true)
  const [audioTrackSelection, setAudioTrackSelection] = useState<AudioTrackSelection | null>(null)
  const [isRepeatEnabled, setIsRepeatEnabled] = useState(false)
  const [transcodeStatus, setTranscodeStatus] = useState<TranscodeStatus>({ status: "idle" })
  const { t } = useTranslation()

  const handleTranscodeStatusChange = useCallback(
    (status: TranscodeStatus) => {
      if (status.status === "error") {
        const messageKey =
          status.reason === "incompatible-flv-codec"
            ? "transcoding.flvCodecError"
            : "transcoding.error"
        alert(t(messageKey))
        setTranscodeStatus({ status: "idle" })
        setIsPaused(true)
        return
      }
      setTranscodeStatus(status)
    },
    [t],
  )

  const videoFileHash = useMemo(() => {
    const allMediaFilesAndSizes = mediaFiles
      .map((mediaFile) => mediaFile.displayName + getMediaSourceKey(mediaFile))
      .join("")
    return "video-hash-" + hashCode(allMediaFilesAndSizes + currentIndex)
  }, [mediaFiles, currentIndex])

  const currentMediaFile = mediaFiles[currentIndex] || null
  const isAudio = currentMediaFile?.type === "audio"
  const shouldEnableAudioAnalyzer = isAudio && currentMediaFile?.source === "file"
  const mediaElementModeKey = shouldEnableAudioAnalyzer ? "analyzed-media" : "plain-media"
  const hasMultipleMedia = mediaFiles.length > 1
  const isPreviousMediaDisabled = hasMultipleMedia && !isRepeatEnabled && currentIndex === 0
  const isNextMediaDisabled = hasMultipleMedia && !isRepeatEnabled && currentIndex === mediaFiles.length - 1

  const resetAnalyzer = useCallback(() => {
    analyzer.current?.destroy()
    analyzer.current = null
  }, [])

  useEffect(() => {
    return () => resetAnalyzer()
  }, [resetAnalyzer])

  useEffect(() => {
    if (!shouldEnableAudioAnalyzer) {
      // A MediaElementSourceNode is permanently tied to its DOM media element,
      // so leaving analyzer mode must also release the old analyzer instance.
      resetAnalyzer()
    }
  }, [resetAnalyzer, shouldEnableAudioAnalyzer])

  const goToPreviousMedia = useCallback(() => {
    if (mediaFiles.length < 2) return false
    if (currentIndex > 0) { setCurrentIndex(currentIndex - 1); return true }
    if (isRepeatEnabled) { setCurrentIndex(mediaFiles.length - 1); return true }
    return false
  }, [currentIndex, isRepeatEnabled, mediaFiles.length, setCurrentIndex])

  const goToNextMedia = useCallback(() => {
    if (mediaFiles.length < 2) return false
    if (currentIndex < mediaFiles.length - 1) { setCurrentIndex(currentIndex + 1); return true }
    if (isRepeatEnabled) { setCurrentIndex(0); return true }
    return false
  }, [currentIndex, isRepeatEnabled, mediaFiles.length, setCurrentIndex])

  const handleTimeUpdate = useCallback(
    (video: PlayableMedia) => {
      setCurrentTime(formatTime(video.currentTime))
      setSeekValue((video.currentTime / video.duration) * 100 + "")
      setCurrentTimeMs(video.currentTime * 1000)
      if (video.duration > 90) {
        if (video.currentTime >= 30 && video.currentTime < video.duration - 30) {
          localStorage.setItem(videoFileHash, video.currentTime + "")
        } else if (video.currentTime < 30 || video.currentTime >= video.duration - 30) {
          localStorage.removeItem(videoFileHash)
        }
      }
    },
    [videoFileHash],
  )

  const handleLoadedMetadata = useCallback(
    (video: PlayableMedia) => {
      if (isAudio) {
        if (!shouldEnableAudioAnalyzer || !(video instanceof HTMLVideoElement)) {
          // Remote URLs can fail Web Audio security checks, so keep playback running without the analyzer.
          // The analyzer also needs a media element to listen to.
          resetAnalyzer()
        } else if (analyzerContainer.current && analyzer.current === null) {
          try {
            analyzer.current = new AudioMotionAnalyzer(analyzerContainer.current, {
              source: video,
              overlay: true,
              showBgColor: false,
              smoothing: 0.8,
              showScaleX: false,
            })
          } catch (error) {
            resetAnalyzer()
            console.error("Failed to initialize audio analyzer:", error)
          }
        }
      } else {
        resetAnalyzer()
      }
      setTotalTime(formatTime(video.duration))
      const savedPlaybackPosition = localStorage.getItem(videoFileHash)
      if (video.videoWidth > 0 && savedPlaybackPosition) {
        const newCurrentTime = Number(savedPlaybackPosition)
        video.currentTime = newCurrentTime > 10 ? newCurrentTime - 10 : 0
        setSeekValue((video.currentTime / video.duration) * 100 + "")
      } else {
        setSeekValue("0")
      }
      setDuration(video.duration)
      setVideoRatio(video.videoWidth / video.videoHeight)
      video.play().then(
        () => setIsPaused(false),
        () => setIsPaused(videoRef.current?.paused ?? true),
      )
    },
    [isAudio, shouldEnableAudioAnalyzer, resetAnalyzer, videoFileHash],
  )

  const handleEnded = useCallback(
    (video: PlayableMedia) => {
      localStorage.removeItem(videoFileHash)
      if (goToNextMedia()) {
        setShowControls(true)
      } else if (isRepeatEnabled && mediaFiles.length === 1) {
        video.currentTime = 0
        void video.play().then(() => setIsPaused(false))
        setShowControls(true)
      } else {
        setIsPaused(true)
        setShowControls(true)
      }
    },
    [goToNextMedia, isRepeatEnabled, mediaFiles.length, videoFileHash],
  )

  return (
    <PlaybackProvider
      videoRef={videoRef}
      mediaElementKey={mediaElementModeKey}
      isPaused={isPaused}
      setIsPaused={setIsPaused}
      isAudio={isAudio}
      isPlaySpeedSupported={isPlaySpeedSupported}
      audioTrackSelection={audioTrackSelection}
      currentTime={currentTime}
      totalTime={totalTime}
      seekValue={seekValue}
      duration={duration}
    >
      <SubtitleProvider mediaFiles={mediaFiles} currentIndex={currentIndex} videoFileHash={videoFileHash}>
        <div className="fixed top-0 right-0 bottom-0 left-0">
          <VideoPlayer
            key={mediaElementModeKey}
            mediaFiles={mediaFiles}
            currentIndex={currentIndex}
            ref={videoRef}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onEnded={handleEnded}
            onTranscodeStatusChange={handleTranscodeStatusChange}
            onPlaySpeedSupportChange={setIsPlaySpeedSupported}
            onAudioTracksChange={setAudioTrackSelection}
          />
          <AudioOverlay
            analyzerContainerRef={analyzerContainer}
            isAudio={isAudio}
            mediaFile={currentMediaFile}
          />
          <SubtitleOverlay currentTimeMs={currentTimeMs} videoRatio={videoRatio} />
          {transcodeStatus.status === "active" && (
            <TranscodingOverlay
              phase={transcodeStatus.phase}
              progress={transcodeStatus.progress}
              indeterminate={transcodeStatus.indeterminate}
            />
          )}
          <VideoControls
            playlist={{
              mediaFiles,
              currentIndex,
              setCurrentIndex,
              hasMultipleMedia,
              isPreviousMediaDisabled,
              isNextMediaDisabled,
              goToPreviousMedia,
              goToNextMedia,
              isRepeatEnabled,
              toggleRepeatEnabled: () => setIsRepeatEnabled((prev) => !prev),
              exit,
              setMedia,
            }}
            showControls={showControls}
            setShowControls={setShowControls}
          />
        </div>
      </SubtitleProvider>
    </PlaybackProvider>
  )
}

export default Player
