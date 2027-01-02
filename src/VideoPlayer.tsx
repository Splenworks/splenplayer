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
import type { AudioTrackSelection, MediaTrack } from "./types/MediaTrack"
import type { PlayableMedia } from "./types/PlayableMedia"
import {
  getMediaSourceKey,
  isFlvLocalMediaFile,
  isWmaLocalMediaFile,
} from "./utils/getMediaFiles"
import type { MediabunnyPlayer, MediabunnyPlayerCallbacks } from "./utils/mediabunnyPlayer"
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
  onAudioTracksChange?: (selection: AudioTrackSelection | null) => void
}

const waitForEvent = (video: HTMLVideoElement, type: "loadedmetadata" | "seeked") =>
  new Promise<void>((resolve, reject) => {
    video.addEventListener(type, () => resolve(), { once: true })
    video.addEventListener("error", () => reject(video.error), { once: true })
  })

/** Only Safari tells which audio track it plays. Returns -1 if that's unknown. */
const getEnabledAudioTrackIndex = (video: HTMLVideoElement, trackCount: number) => {
  const { audioTracks } = video as { audioTracks?: ArrayLike<{ enabled: boolean }> }
  const enabled = Array.from(audioTracks ?? [], (track) => track.enabled)
  const isClear = enabled.length === trackCount && enabled.filter(Boolean).length === 1
  return isClear ? enabled.indexOf(true) : -1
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
      onAudioTracksChange,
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
    // Kept for the next files, so that a whole series plays in the same language.
    const pickedAudioTrackRef = useRef<MediaTrack | null>(null)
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
        // It has to be a new one each time, or else <video> may not notice that it should load.
        if (objectUrl) URL.revokeObjectURL(objectUrl)
        objectUrl = URL.createObjectURL(media.file)
        setLocalVideoSrc({ sourceKey, url: objectUrl })
      }

      const handlePlayerError = (error: unknown) => {
        if (cancelled) return
        console.error("Failed to play media file:", error)
        onTranscodeStatusChange?.({ status: "error" })
      }

      let audioTracks: MediaTrack[] = []
      // The one that <video> plays. Null if it can't play the file.
      let nativeAudioTrackId: string | null = null
      // The one that is playing, and the one that should be.
      let audioTrackId: string | null = null
      let wantedAudioTrackId: string | null = null
      // Files get loaded, and audio tracks switched, one after the other.
      let queue = Promise.resolve()

      const showAudioTracks = () => {
        onAudioTracksChange?.(
          audioTracks.length > 1
            ? { tracks: audioTracks, selectedId: wantedAudioTrackId, select: selectAudioTrack }
            : null,
        )
      }

      const getVolume = () => Number(localStorage.getItem("volume") || "0.5")

      const getCallbacks = (
        onLoadedMetadata: MediabunnyPlayerCallbacks["onLoadedMetadata"],
      ): MediabunnyPlayerCallbacks => ({
        onTimeUpdate: (target) => listenersRef.current.onTimeUpdate?.(target),
        onLoadedMetadata,
        onEnded: (target) => listenersRef.current.onEnded?.(target),
        onError: handlePlayerError,
      })

      const playWithMediabunny = async (skipNative: boolean) => {
        try {
          const { MediabunnyPlayer, prepareMedia } = await import("./utils/mediabunnyPlayer")
          if (cancelled) return true
          const { prepared, ...audio } = await prepareMedia(media.file, {
            skipNative,
            pickedAudioTrack: pickedAudioTrackRef.current,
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
          if (!cancelled) {
            audioTracks = audio.audioTracks
            audioTrackId = wantedAudioTrackId = audio.audioTrackId
            if (!skipNative) nativeAudioTrackId = audio.nativeAudioTrackId
            showAudioTracks()
          }
          if (cancelled || !prepared || !canvasRef.current) {
            prepared?.inputs.forEach((input) => input.dispose())
            return cancelled
          }
          player = new MediabunnyPlayer(
            prepared,
            canvasRef.current,
            getVolume(),
            getCallbacks((target) => listenersRef.current.onLoadedMetadata?.(target)),
          )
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

      // Safari may prefer the language of the system over the default track.
      const correctNativeAudioTrack = (video: HTMLVideoElement) => {
        const index = getEnabledAudioTrackIndex(video, audioTracks.length)
        if (index !== -1) nativeAudioTrackId = audioTracks[index].id
      }

      /** Lets the next player go on from where the current one is. */
      const handOver = async (
        current: PlayableMedia,
        next: PlayableMedia,
        waitUntilSeeked: () => Promise<void>,
      ) => {
        const wasPaused = current.paused
        current.pause()
        try {
          next.volume = current.volume
          next.currentTime = current.currentTime
          // Only show the next player once it has a picture.
          await waitUntilSeeked()
          if (!wasPaused && !cancelled) await next.play()
        } catch (error) {
          if (!wasPaused && !cancelled) void current.play()
          throw error
        }
      }

      const switchToMediabunny = async (pickedAudioTrack: MediaTrack) => {
        const video = internalVideoRef.current
        const canvas = canvasRef.current
        if (!video || !canvas) return false
        // There's nothing to go on from yet.
        if (video.readyState === HTMLMediaElement.HAVE_NOTHING) return playWithMediabunny(true)

        const { MediabunnyPlayer, prepareMedia } = await import("./utils/mediabunnyPlayer")
        const { prepared } = await prepareMedia(media.file, { skipNative: true, pickedAudioTrack })
        if (!prepared) return false

        let handedOver = Promise.resolve()
        const nextPlayer = new MediabunnyPlayer(
          prepared,
          canvas,
          getVolume(),
          getCallbacks((target) => {
            handedOver = handOver(video, target, () => nextPlayer.seeked)
          }),
        )
        try {
          if (!cancelled) await nextPlayer.load()
          await handedOver
        } catch (error) {
          nextPlayer.destroy()
          throw error
        }
        if (cancelled) {
          nextPlayer.destroy()
          return true
        }
        player = nextPlayer
        setLocalVideoSrc(null)
        setMediabunnyPlayer(nextPlayer)
        return true
      }

      /** Goes back to <video>, the only one that can change the speed. */
      const switchToNative = async (currentPlayer: MediabunnyPlayer, id: string) => {
        const video = internalVideoRef.current
        if (!video) return false
        try {
          const loaded = waitForEvent(video, "loadedmetadata")
          playNatively()
          await loaded
          if (cancelled) return true
          correctNativeAudioTrack(video)
          if (video.videoWidth === 0 || id !== nativeAudioTrackId) {
            throw new Error("The browser plays something else.")
          }
          await handOver(currentPlayer, video, () => waitForEvent(video, "seeked"))
        } catch (error) {
          if (cancelled) return true
          console.error("Failed to go back to the <video> element:", error)
          nativeAudioTrackId = null
          setLocalVideoSrc(null)
          return false
        }
        if (cancelled) return true
        player = null
        setMediabunnyPlayer(null)
        currentPlayer.destroy()
        return true
      }

      /** Leaves the track to <video> if possible, and all others to MediabunnyPlayer. */
      const playAudioTrack = async (track: MediaTrack) => {
        const { id } = track
        if (id === nativeAudioTrackId && (!player || (await switchToNative(player, id)))) return
        if (player) {
          await player.selectAudioTrack(id)
        } else if (!(await switchToMediabunny(track))) {
          throw new Error(`Can't play audio track ${id}.`)
        }
      }

      const selectAudioTrack = (id: string) => {
        const track = audioTracks.find((audioTrack) => audioTrack.id === id)
        const video = internalVideoRef.current
        if (!player && video) correctNativeAudioTrack(video)
        const isSelected = id === wantedAudioTrackId && (player || id === nativeAudioTrackId)
        if (!track || isSelected) return
        pickedAudioTrackRef.current = track
        wantedAudioTrackId = id
        showAudioTracks()
        queue = queue.then(async () => {
          // Another one was picked in the meantime.
          if (cancelled || id !== wantedAudioTrackId) return
          try {
            await playAudioTrack(track)
            audioTrackId = id
          } catch (error) {
            if (cancelled) return
            console.error("Failed to switch to another audio track:", error)
            if (id !== wantedAudioTrackId) return
            wantedAudioTrackId = audioTrackId
            showAudioTracks()
          }
        })
      }

      handleNativeFailureRef.current = () => {
        // Only try once per file.
        handleNativeFailureRef.current = null
        nativeAudioTrackId = null
        const isPlaying = queue.then(() => player !== null || playWithMediabunny(true))
        queue = isPlaying.then(() => {})
        return isPlaying
      }

      if (media.type === "video") {
        // <video> doesn't tell when it skips a track it can't decode, for example
        // AC-3 audio, so the file has to be checked beforehand.
        queue = playWithMediabunny(false).then((isPlaying) => {
          if (!isPlaying && !cancelled) playNatively()
        })
      } else {
        playNatively()
      }

      return () => {
        cancelled = true
        handleNativeFailureRef.current = null
        onAudioTracksChange?.(null)
        if (objectUrl) URL.revokeObjectURL(objectUrl)
        if (player) {
          player.destroy()
          setMediabunnyPlayer(null)
        }
        onTranscodeStatusChange?.({ status: "idle" })
      }
    }, [media, onTranscodeStatusChange, onAudioTracksChange])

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

    // While the other player is active, <video> is either empty or about to take over again.
    const isNativeActive = mediabunnyPlayer === null

    const handleNativeLoadedMetadata = (event: SyntheticEvent<HTMLVideoElement>) => {
      if (!isNativeActive) return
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
      if (!isNativeActive) return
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
            !isNativeActive && "hidden",
          )}
          onTimeUpdate={(event) => {
            if (isNativeActive) onTimeUpdate?.(event.currentTarget)
          }}
          onLoadedMetadata={handleNativeLoadedMetadata}
          onEnded={(event) => {
            if (isNativeActive) onEnded?.(event.currentTarget)
          }}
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
