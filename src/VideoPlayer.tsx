import type { MediaPlayerClass } from "dashjs"
import Hls from "hls.js"
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type SyntheticEvent,
} from "react"
import { twJoin } from "tailwind-merge"
import type { MediaFile } from "./types/MediaFiles"
import type { PlayableMedia } from "./types/PlayableMedia"
import {
  getMediaSourceKey,
  isFlvLocalMediaFile,
  isWmaLocalMediaFile,
} from "./utils/getMediaFiles"
import type { MediabunnyPlayer } from "./utils/mediabunnyPlayer"
import {
  getCachedTranscodedUrl,
  IncompatibleFlvCodecError,
  transcodeFlvToMp4,
  transcodeWmaToMp3,
  type TranscodeStatus,
} from "./utils/mediaTranscoder"

interface VideoPlayerProps {
  mediaFiles: MediaFile[]
  currentIndex: number
  onTimeUpdate?: (media: PlayableMedia) => void
  onLoadedMetadata?: (media: PlayableMedia) => void
  onEnded?: (media: PlayableMedia) => void
  onTranscodeStatusChange?: (status: TranscodeStatus) => void
  onPlaySpeedSupportChange?: (isSupported: boolean) => void
}

const VideoPlayer = forwardRef<PlayableMedia, VideoPlayerProps>(
  (
    {
      mediaFiles,
      currentIndex,
      onTimeUpdate,
      onLoadedMetadata,
      onEnded,
      onTranscodeStatusChange,
      onPlaySpeedSupportChange,
    },
    mediaRef,
  ) => {
    const media = mediaFiles[currentIndex]
    const [localVideoSrc, setLocalVideoSrc] = useState<{
      sourceKey: string
      url: string
    } | null>(null)
    const internalVideoRef = useRef<HTMLVideoElement | null>(null)
    const hlsRef = useRef<Hls | null>(null)
    const dashPlayerRef = useRef<MediaPlayerClass | null>(null)

    const canvasRef = useRef<HTMLCanvasElement | null>(null)
    // Takes over from the <video> element for files the browser can't decode.
    const [mediabunnyPlayer, setMediabunnyPlayer] = useState<MediabunnyPlayer | null>(null)
    // Hands the current local file over to MediabunnyPlayer. Resolves to false if that can't help.
    const handleNativeFailureRef = useRef<(() => Promise<boolean>) | null>(null)
    const listenersRef = useRef({ onTimeUpdate, onLoadedMetadata, onEnded })

    useEffect(() => {
      listenersRef.current = { onTimeUpdate, onLoadedMetadata, onEnded }
    }, [onTimeUpdate, onLoadedMetadata, onEnded])

    useImperativeHandle<PlayableMedia | null, PlayableMedia | null>(
      mediaRef,
      () => mediabunnyPlayer ?? internalVideoRef.current,
      [mediabunnyPlayer],
    )

    useEffect(() => {
      onPlaySpeedSupportChange?.(mediabunnyPlayer === null)
    }, [mediabunnyPlayer, onPlaySpeedSupportChange])

    const destroyHls = useCallback(() => {
      hlsRef.current?.destroy()
      hlsRef.current = null
    }, [])

    const destroyDash = useCallback(() => {
      dashPlayerRef.current?.reset()
      dashPlayerRef.current = null
    }, [])

    const destroyStreamingPlayers = useCallback(() => {
      destroyHls()
      destroyDash()
    }, [destroyDash, destroyHls])

    const mediaSourceKey = media ? getMediaSourceKey(media) : null

    useEffect(() => {
      if (!media || media.source === "url") {
        return
      }

      const sourceKey = getMediaSourceKey(media)

      const transcodeFn = isWmaLocalMediaFile(media)
        ? transcodeWmaToMp3
        : isFlvLocalMediaFile(media)
          ? transcodeFlvToMp4
          : null

      if (transcodeFn) {
        const cachedUrl = getCachedTranscodedUrl(sourceKey)
        if (cachedUrl) {
          setLocalVideoSrc({ sourceKey, url: cachedUrl })
          onTranscodeStatusChange?.({ status: "idle" })
          return
        }

        let cancelled = false
        transcodeFn(media.file, sourceKey, (status) => {
          if (cancelled) return
          onTranscodeStatusChange?.(status)
        })
          .then((blobUrl) => {
            if (cancelled) return
            setLocalVideoSrc({ sourceKey, url: blobUrl })
            onTranscodeStatusChange?.({ status: "idle" })
          })
          .catch((error: unknown) => {
            if (cancelled) return
            console.error("Failed to transcode media file:", error)
            const reason =
              error instanceof IncompatibleFlvCodecError ? "incompatible-flv-codec" : undefined
            onTranscodeStatusChange?.({ status: "error", reason })
          })

        return () => {
          cancelled = true
        }
      }

      let cancelled = false
      let objectUrl: string | null = null
      let player: MediabunnyPlayer | null = null

      const playNatively = () => {
        // The object URL has to be created after commit; doing it during render causes
        // a throwaway StrictMode render in dev to produce a revoked blob request.
        objectUrl = URL.createObjectURL(media.file)
        setLocalVideoSrc({ sourceKey, url: objectUrl })
      }

      const handlePlayerError = (error: unknown) => {
        if (cancelled) return
        console.error("Failed to play media file:", error)
        onTranscodeStatusChange?.({ status: "error" })
      }

      const playWithMediabunny = async (nativeFailed: boolean) => {
        try {
          const { MediabunnyPlayer, prepareMedia } = await import("./utils/mediabunnyPlayer")
          if (cancelled) return true
          const prepared = await prepareMedia(media.file, {
            nativeFailed,
            onDecoderNeeded: () => {
              if (cancelled) return
              onTranscodeStatusChange?.({
                status: "active",
                phase: "loading",
                progress: 0,
                indeterminate: true,
              })
            },
          })
          if (cancelled || !prepared || !canvasRef.current) {
            prepared?.inputs.forEach((input) => input.dispose())
            return cancelled
          }
          const volume = Number(localStorage.getItem("volume") || "0.5")
          player = new MediabunnyPlayer(prepared, canvasRef.current, volume, {
            onTimeUpdate: (target) => listenersRef.current.onTimeUpdate?.(target),
            onLoadedMetadata: (target) => listenersRef.current.onLoadedMetadata?.(target),
            onEnded: (target) => listenersRef.current.onEnded?.(target),
            onError: handlePlayerError,
          })
          setLocalVideoSrc(null)
          setMediabunnyPlayer(player)
          await player.load()
          return true
        } catch (error) {
          if (cancelled) return true
          if (player) {
            handlePlayerError(error)
            return true
          }
          console.error("Failed to prepare media file:", error)
          return false
        } finally {
          if (!cancelled) onTranscodeStatusChange?.({ status: "idle" })
        }
      }

      handleNativeFailureRef.current = () => {
        // Only try once per file.
        handleNativeFailureRef.current = null
        return playWithMediabunny(true)
      }

      if (media.type === "video") {
        // <video> doesn't tell when it skips a track it can't decode, for example
        // AC-3 audio, so the file has to be checked beforehand.
        void playWithMediabunny(false).then((isPlaying) => {
          if (!isPlaying && !cancelled) playNatively()
        })
      } else {
        playNatively()
      }

      return () => {
        cancelled = true
        handleNativeFailureRef.current = null
        if (objectUrl) URL.revokeObjectURL(objectUrl)
        if (player) {
          player.destroy()
          setMediabunnyPlayer(null)
        }
        onTranscodeStatusChange?.({ status: "idle" })
      }
    }, [media, onTranscodeStatusChange])

    const videoSrc =
      media?.source === "url"
        ? media.url
        : localVideoSrc?.sourceKey === mediaSourceKey
          ? localVideoSrc.url
          : undefined

    useEffect(() => {
      const video = internalVideoRef.current
      if (!video) {
        return
      }

      destroyStreamingPlayers()

      if (!videoSrc) {
        video.removeAttribute("src")
        video.load()
        return
      }

      const isHlsUrl =
        media?.source === "url" && new URL(media.url).pathname.toLowerCase().endsWith(".m3u8")
      const isDashUrl =
        media?.source === "url" && new URL(media.url).pathname.toLowerCase().endsWith(".mpd")

      if (isHlsUrl) {
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = videoSrc
          return
        }

        if (Hls.isSupported()) {
          video.removeAttribute("src")
          video.load()
          const hls = new Hls()
          hlsRef.current = hls
          hls.loadSource(videoSrc)
          hls.attachMedia(video)
          return () => {
            destroyStreamingPlayers()
          }
        }
      }

      if (isDashUrl) {
        let isCancelled = false
        video.removeAttribute("src")
        video.load()
        void import("dashjs")
          .then((dashjs) => {
            if (isCancelled) {
              return
            }

            const dashPlayer = dashjs.MediaPlayer().create()
            dashPlayerRef.current = dashPlayer
            dashPlayer.initialize(video, videoSrc, false)
          })
          .catch((error: unknown) => {
            if (!isCancelled) {
              console.error("Failed to initialize DASH playback:", error)
            }
          })
        return () => {
          isCancelled = true
          destroyStreamingPlayers()
        }
      }

      video.src = videoSrc

      return () => {
        destroyStreamingPlayers()
      }
    }, [destroyStreamingPlayers, media, videoSrc])

    const isLocalFile = media?.source === "file"

    const handleNativeLoadedMetadata = (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget
      const handleNativeFailure = handleNativeFailureRef.current
      if (isLocalFile && media.type === "video" && video.videoWidth === 0 && handleNativeFailure) {
        // The browser found the sound but not the picture.
        const { src } = video
        void handleNativeFailure().then((isPlaying) => {
          if (!isPlaying && video.src === src) onLoadedMetadata?.(video)
        })
        return
      }
      onLoadedMetadata?.(video)
    }

    const handleNativeError = (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget
      const { error, src } = video
      if (!isLocalFile || !error || src !== videoSrc) return
      console.error("Failed to play media file:", error)
      void (handleNativeFailureRef.current?.() ?? Promise.resolve(false)).then((isPlaying) => {
        if (!isPlaying && video.src === src) onTranscodeStatusChange?.({ status: "error" })
      })
    }

    return (
      <div className="fixed bottom-0 left-0 right-0 top-0 flex items-center justify-center bg-black">
        <video
          ref={internalVideoRef}
          className={twJoin(
            "max-h-full min-h-full min-w-full max-w-full",
            mediabunnyPlayer && "hidden",
          )}
          onTimeUpdate={(event) => onTimeUpdate?.(event.currentTarget)}
          onLoadedMetadata={handleNativeLoadedMetadata}
          onEnded={(event) => onEnded?.(event.currentTarget)}
          onError={handleNativeError}
        />
        <canvas
          ref={canvasRef}
          className={twJoin("h-full w-full object-contain", !mediabunnyPlayer && "hidden")}
        />
      </div>
    )
  },
)

export default VideoPlayer
