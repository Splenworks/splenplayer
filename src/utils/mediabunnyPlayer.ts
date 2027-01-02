/*!
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Adapted from Mediabunny's media player example, (c) Vanilagy and contributors:
 * https://github.com/Vanilagy/mediabunny/tree/main/examples/media-player
 */

// Plays files the <video> element can't decode (ProRes, HEVC without hardware
// support, AC-3/DTS/TrueHD audio, ...). Frames are decoded on the fly and drawn
// to a canvas, and audio goes through Web Audio. The file is read from disk
// piece by piece, so its size doesn't matter.

import {
  ALL_FORMATS,
  AudioBufferSink,
  BlobSource,
  CanvasSink,
  EncodedPacketSink,
  Input,
  MatroskaInputFormat,
  type AudioCodec,
  type InputAudioTrack,
  type InputVideoTrack,
  type VideoCodec,
  type WrappedAudioBuffer,
  type WrappedCanvas,
} from "mediabunny"
import type { MediaTrack } from "../types/MediaTrack"
import type { PlayableMedia } from "../types/PlayableMedia"
import { isFirefox } from "./browser"
import { downmixToStereo } from "./downmix"
import { addMissingMkvIndex } from "./mkvIndex"
import { ScreenWakeLock } from "./screenWakeLock"

// How far ahead of the playback position audio gets scheduled.
const AUDIO_LOOKAHEAD_SECONDS = 2
// Playback starts with at least this much audio, and video has to wait below it.
const MIN_BUFFERED_AUDIO_SECONDS = 0.5
const TIME_UPDATE_INTERVAL_MS = 250
// Once the picture is this late, look for a later key frame to jump to.
const MAX_VIDEO_LAG_SECONDS = 0.5
const CATCH_UP_INTERVAL_MS = 500
const AUTOPLAY_TIMEOUT_MS = 1000

export interface PreparedMedia {
  inputs: Input[]
  videoTrack: InputVideoTrack | null
  audioTrack: InputAudioTrack | null
  /** Every one in the file, even if it can't be played. */
  audioTracks: InputAudioTrack[]
  /** False for files that may have been cut off, whatever duration they claim to have. */
  isDurationReliable: boolean
}

export interface MediabunnyPlayerCallbacks {
  onLoadedMetadata: (media: PlayableMedia) => void
  onTimeUpdate: (media: PlayableMedia) => void
  onEnded: (media: PlayableMedia) => void
  onError: (error: unknown) => void
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const registrations = new Map<string, Promise<void>>()

const registerOnce = (name: string, register: () => Promise<void>) => {
  let registration = registrations.get(name)
  if (!registration) {
    registration = register().catch((error: unknown) => {
      registrations.delete(name)
      throw error
    })
    registrations.set(name, registration)
  }
  return registration
}

// Each decoder is a sizable WebAssembly bundle, so only load what the file needs.
const loadDecoder = async (codec: VideoCodec | AudioCodec) => {
  switch (codec) {
    case "prores":
      return registerOnce("prores", async () =>
        (await import("@mediabunny/prores")).registerProresDecoder(),
      )
    case "hevc":
      return registerOnce("hevc", async () => {
        await (await import("@hevcjs/mediabunny-plugin")).registerHevcDecoder()
      })
    case "ac3":
    case "eac3":
      return registerOnce("ac3", async () => (await import("@mediabunny/ac3")).registerAc3Decoder())
    case "dts":
      return registerOnce("dts", async () => (await import("@mediabunny/dts")).registerDtsDecoder())
    case "truehd":
      return registerOnce("truehd", async () =>
        (await import("@mediabunny/truehd")).registerTrueHdDecoder(),
      )
  }
}

export const canDecode = async (track: InputVideoTrack | InputAudioTrack) => {
  const codec = await track.getCodec()
  if (codec === null) return false
  if (await track.canDecode()) return true
  await loadDecoder(codec)
  return track.canDecode()
}

const canPlayNatively = async (track: InputVideoTrack | InputAudioTrack) => {
  const codec = await track.getCodec()
  // <video> plays PCM, but canPlayType() has no codec string to ask about it.
  // For codecs that are unknown to Mediabunny, <video> is the only option left.
  if (codec === null || codec.startsWith("pcm-")) return true
  const codecString = await track.getCodecParameterString()
  if (!codecString) return codec !== "prores"
  const element = document.createElement("video")
  return ["video/mp4", "video/webm"].some(
    (type) => element.canPlayType(`${type}; codecs="${codecString}"`) !== "",
  )
}

const openInputs = (file: Blob) => {
  // Audio gets a reader of its own, which jumps from one audio packet to the next.
  // Otherwise its small reads have to wait for the video frames in between, and at
  // ProRes bitrates (100+ MB/s) the sound arrives too late.
  const videoInput = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  const audioInput = new Input({
    source: new BlobSource(file, { useStreamReader: false }),
    formats: ALL_FORMATS,
  })
  return [videoInput, audioInput]
}

// Codecs that loadDecoder() can take care of, so there's no need to load it just to find out.
const LOADABLE_CODECS = new Set(["prores", "hevc", "ac3", "eac3", "dts", "truehd"])

const isPlayable = async (track: InputVideoTrack | InputAudioTrack) => {
  const codec = await track.getCodec()
  return codec !== null && (LOADABLE_CODECS.has(codec) || (await track.canDecode()))
}

const describeAudioTrack = async (track: InputAudioTrack): Promise<MediaTrack> => {
  const language = await track.getLanguageCode()
  return {
    id: String(track.id),
    language: language === "und" ? null : language,
    title: (await track.getName())?.trim() || null,
    channelCount: await track.getNumberOfChannels(),
  }
}

/** Finds the track that is most like the one that was picked, maybe in another file. */
const findSimilarTrack = (tracks: MediaTrack[], picked: MediaTrack) => {
  const sameLanguage = tracks.filter(({ language }) => language === picked.language)
  const sameTitle = sameLanguage.filter(({ title }) => title === picked.title)
  return (
    sameTitle.find(({ id }) => id === picked.id) ??
    // Without a language, only a title can tell that it's the same kind of track.
    (picked.language || picked.title ? sameTitle[0] : undefined) ??
    (picked.language ? sameLanguage[0] : undefined)
  )
}

/** Finds out which audio track <video> plays, which it doesn't tell in most browsers. */
const findNativeAudioTrack = async (tracks: InputAudioTrack[], isMkv: boolean) => {
  const nativeTracks: InputAudioTrack[] = []
  for (const track of tracks) {
    const isKnown = (await track.getCodec()) !== null
    if (isKnown && (await canPlayNatively(track))) nativeTracks.push(track)
  }
  // Firefox ignores which track is the default one, and Chromium does so in MKV files.
  if (isFirefox || isMkv) return nativeTracks[0]
  for (const track of nativeTracks) {
    if ((await track.getDisposition()).default) return track
  }
  return nativeTracks[0]
}

export interface PrepareMediaOptions {
  /** Set this once <video> has given up, or can't play the audio track that was picked. */
  skipNative: boolean
  /** The audio track that the user picked last, in this file or another one. */
  pickedAudioTrack: MediaTrack | null
  onDecoderNeeded?: () => void
}

export interface PrepareMediaResult {
  /**
   * Null when the file should be left to <video>: either that can play all of it,
   * or we wouldn't do any better.
   */
  prepared: PreparedMedia | null
  /** The audio tracks that MediabunnyPlayer can play. */
  audioTracks: MediaTrack[]
  audioTrackId: string | null
  /** The audio track that <video> plays. Null if it can't play the file. */
  nativeAudioTrackId: string | null
}

/** Opens a file for playback without the <video> element. */
export const prepareMedia = async (
  file: File,
  { skipNative, pickedAudioTrack, onDecoderNeeded }: PrepareMediaOptions,
): Promise<PrepareMediaResult> => {
  const unplayable: PrepareMediaResult = {
    prepared: null,
    audioTracks: [],
    audioTrackId: null,
    nativeAudioTrackId: null,
  }
  let inputs = openInputs(file)
  let prepared: PreparedMedia | null = null
  try {
    const [videoInput, audioInput] = inputs
    if (!(await videoInput.canRead())) return unplayable
    const isMkv = (await videoInput.getFormat()) instanceof MatroskaInputFormat
    let videoTrack = await videoInput.getPrimaryVideoTrack()
    let allAudioTracks = await audioInput.getAudioTracks()
    const primaryAudioTrack = await audioInput.getPrimaryAudioTrack()

    const playableAudioTracks: InputAudioTrack[] = []
    for (const track of allAudioTracks) {
      if (await isPlayable(track)) playableAudioTracks.push(track)
    }
    const audioTracks = await Promise.all(playableAudioTracks.map(describeAudioTrack))
    const pickedId = pickedAudioTrack && findSimilarTrack(audioTracks, pickedAudioTrack)?.id
    const pickedTrack = playableAudioTracks.find((track) => String(track.id) === pickedId)
    const wantedAudioTrack = pickedTrack ?? primaryAudioTrack

    let native: PrepareMediaResult | null = null
    if (!skipNative && (!videoTrack || (await canPlayNatively(videoTrack)))) {
      const nativeAudioTrack = await findNativeAudioTrack(allAudioTracks, isMkv)
      const isAudioNative = pickedTrack
        ? pickedTrack === nativeAudioTrack
        : !primaryAudioTrack || (await canPlayNatively(primaryAudioTrack))
      // Switching to another audio track means to take over from <video>.
      const canSwitch = !videoTrack || (await isPlayable(videoTrack))
      const nativeAudioTrackId = nativeAudioTrack ? String(nativeAudioTrack.id) : null
      native = {
        prepared: null,
        audioTracks: canSwitch ? audioTracks : [],
        audioTrackId: nativeAudioTrackId,
        nativeAudioTrackId,
      }
      if (isAudioNative) return native
    }

    onDecoderNeeded?.()
    // A picture without sound is better than sound without a picture.
    if (videoTrack && !(await canDecode(videoTrack))) {
      return native ? { ...native, audioTracks: [] } : unplayable
    }
    let audioTrack: InputAudioTrack | null = null
    for (const track of [wantedAudioTrack, ...playableAudioTracks]) {
      if (!track || !(await canDecode(track))) continue
      audioTrack = track
      break
    }
    if (!audioTrack && (native || !videoTrack)) return native ?? unplayable

    const indexedFile = isMkv ? await addMissingMkvIndex(file).catch(() => null) : null
    if (indexedFile) {
      inputs.forEach((input) => input.dispose())
      inputs = openInputs(indexedFile)
      videoTrack = await inputs[0].getPrimaryVideoTrack()
      allAudioTracks = await inputs[1].getAudioTracks()
      const audioTrackId = audioTrack?.id
      audioTrack = allAudioTracks.find(({ id }) => id === audioTrackId) ?? null
    }

    prepared = {
      inputs,
      videoTrack,
      audioTrack,
      audioTracks: allAudioTracks,
      isDurationReliable: !indexedFile,
    }
    return {
      prepared,
      audioTracks,
      audioTrackId: audioTrack && String(audioTrack.id),
      nativeAudioTrackId: native?.nativeAudioTrackId ?? null,
    }
  } finally {
    if (!prepared) inputs.forEach((input) => input.dispose())
  }
}

export class MediabunnyPlayer implements PlayableMedia {
  duration = 0
  ended = false
  videoWidth = 0
  videoHeight = 0

  private readonly inputs: Input[]
  private readonly videoTrack: InputVideoTrack | null
  private readonly audioTrack: InputAudioTrack | null
  private readonly audioTracks: InputAudioTrack[]
  private readonly isDurationReliable: boolean
  private readonly canvas: HTMLCanvasElement
  private readonly callbacks: MediabunnyPlayerCallbacks

  private audioContext: AudioContext | null = null
  private gainNode: GainNode | null = null
  private videoSink: CanvasSink | null = null
  private packetSink: EncodedPacketSink | null = null
  private audioSink: AudioBufferSink | null = null

  private currentVolume: number
  private startTimestamp = 0
  private isDestroyed = false

  // `isPlayRequested` is what the user asked for. The clock only runs once
  // seeking is done and the audio context has started.
  private isPlayRequested = false
  private isClockRunning = false
  private isSeeking = false
  private isSeekPending = false
  private runningSeeks = Promise.resolve()
  private timeAtClockStart = 0
  private contextTimeAtClockStart = 0

  private videoIterator: AsyncGenerator<WrappedCanvas, void, unknown> | null = null
  // Set from the moment audio starts buffering until all of it is scheduled.
  private audioIterator: AsyncGenerator<WrappedAudioBuffer, void, unknown> | null = null
  private audioBufferedUntil = 0
  private readonly audioNodes = new Set<AudioBufferSourceNode>()
  private nextFrame: WrappedCanvas | null = null
  // Bumped whenever the running video loop becomes outdated.
  private videoRunId = 0
  private lastCatchUpAt = 0
  private lastTimeUpdateAt = 0

  private readonly screenWakeLock = new ScreenWakeLock()
  private animationFrameId = 0
  private intervalId = 0

  constructor(
    { inputs, videoTrack, audioTrack, audioTracks, isDurationReliable }: PreparedMedia,
    canvas: HTMLCanvasElement,
    volume: number,
    callbacks: MediabunnyPlayerCallbacks,
  ) {
    this.inputs = inputs
    this.videoTrack = videoTrack
    this.audioTrack = audioTrack
    this.audioTracks = audioTracks
    this.isDurationReliable = isDurationReliable
    this.canvas = canvas
    this.currentVolume = volume
    this.callbacks = callbacks
  }

  async load() {
    const { videoTrack, audioTrack } = this
    const tracks = [videoTrack, audioTrack].filter((track) => track !== null)
    const startTimestamps = await Promise.all(tracks.map((track) => track.getFirstTimestamp()))
    const endTimestamps = await Promise.all(
      tracks.map(
        async (track) =>
          (this.isDurationReliable ? await track.getDurationFromMetadata() : null) ??
          (await track.computeDuration()),
      ),
    )
    const startTimestamp = Math.max(Math.min(...startTimestamps), 0)
    const endTimestamp = Math.max(...endTimestamps)
    const sampleRate = await audioTrack?.getSampleRate()
    const width = (await videoTrack?.getDisplayWidth()) ?? 0
    const height = (await videoTrack?.getDisplayHeight()) ?? 0
    if (this.isDestroyed) return

    this.startTimestamp = startTimestamp
    this.duration = Math.max(endTimestamp - startTimestamp, 0)

    // The context's clock also drives files without any sound.
    this.createAudioContext(sampleRate)

    if (videoTrack) {
      this.videoWidth = this.canvas.width = width
      this.videoHeight = this.canvas.height = height
      // Only the current and the next frame are ever around, so two canvases are enough.
      this.videoSink = new CanvasSink(videoTrack, { poolSize: 2, fit: "contain" })
      this.packetSink = new EncodedPacketSink(videoTrack)
    }
    if (audioTrack) {
      this.audioSink = new AudioBufferSink(audioTrack)
    }

    const onAnimationFrame = () => {
      this.tick()
      this.animationFrameId = requestAnimationFrame(onAnimationFrame)
    }
    this.animationFrameId = requestAnimationFrame(onAnimationFrame)
    // Animation frames stop while the tab is hidden, but playback goes on.
    this.intervalId = window.setInterval(() => this.tick(), 500)

    // The listener may resume from a saved position, which draws a frame already.
    this.callbacks.onLoadedMetadata(this)
    if (!this.isSeeking) this.seek(0)
  }

  private createAudioContext(sampleRate?: number) {
    void this.audioContext?.close()
    this.audioContext = new AudioContext({ sampleRate })
    this.gainNode = this.audioContext.createGain()
    this.gainNode.gain.value = this.currentVolume
    this.gainNode.connect(this.audioContext.destination)
  }

  /** Goes on with another audio track from the current position. */
  async selectAudioTrack(id: string) {
    const track = this.audioTracks.find((audioTrack) => String(audioTrack.id) === id)
    if (!track || !(await canDecode(track))) throw new Error(`Can't play audio track ${id}.`)
    const sampleRate = await track.getSampleRate()
    if (this.isDestroyed) return

    this.stopClock()
    this.audioSink = new AudioBufferSink(track)
    // Resampling each buffer by itself would cause clicks between them.
    if (this.audioContext?.sampleRate !== sampleRate) this.createAudioContext(sampleRate)
    if (this.isPlayRequested) await this.play()
  }

  /** Resolves once the picture of the latest position is there. */
  get seeked() {
    return this.runningSeeks
  }

  destroy() {
    this.isDestroyed = true
    this.pause()
    this.videoRunId++
    void this.videoIterator?.return()
    cancelAnimationFrame(this.animationFrameId)
    clearInterval(this.intervalId)
    void this.audioContext?.close()
    this.inputs.forEach((input) => input.dispose())
  }

  get paused() {
    return !this.isPlayRequested
  }

  get volume() {
    return this.currentVolume
  }

  set volume(value: number) {
    this.currentVolume = value
    if (this.gainNode) this.gainNode.gain.value = value
  }

  get currentTime() {
    if (!this.isClockRunning || !this.audioContext) return this.timeAtClockStart
    const { currentTime, outputLatency = 0 } = this.audioContext
    // Follow what is audible right now, which matters with Bluetooth headphones.
    const elapsed = currentTime - outputLatency - this.contextTimeAtClockStart
    return Math.min(this.timeAtClockStart + Math.max(elapsed, 0), this.duration)
  }

  set currentTime(value: number) {
    this.seek(value)
  }

  async play() {
    const context = this.audioContext
    if (!context || this.isDestroyed) return
    this.isPlayRequested = true
    if (this.ended) this.seek(0)

    if (context.state !== "running") {
      // Without a user gesture resume() stays pending instead of failing.
      await Promise.race([
        context.resume(),
        sleep(AUTOPLAY_TIMEOUT_MS),
      ])
      if (this.isDestroyed || !this.isPlayRequested) return
      if ((context.state as AudioContextState) !== "running") {
        this.isPlayRequested = false
        throw new DOMException("Playback needs a user gesture first.", "NotAllowedError")
      }
    }
    this.startClock()
  }

  pause() {
    this.isPlayRequested = false
    this.stopClock()
    this.screenWakeLock.release()
  }

  private seek(time: number) {
    if (this.isDestroyed || !Number.isFinite(time)) return
    this.stopClock()
    this.ended = false
    this.timeAtClockStart = Math.max(0, Math.min(time, this.duration))
    this.emitTimeUpdate()
    this.isSeekPending = true
    if (!this.isSeeking) this.runningSeeks = this.runSeeks()
  }

  // Dragging the progress bar seeks faster than frames can be decoded, so only
  // the latest position is picked up after each finished seek.
  private async runSeeks() {
    this.isSeeking = true
    while (this.isSeekPending && !this.isDestroyed) {
      this.isSeekPending = false
      await this.startVideo(this.timeAtClockStart)
    }
    this.isSeeking = false
    this.startClock()
  }

  private startClock() {
    if (
      !this.audioContext ||
      this.audioContext.state !== "running" ||
      !this.isPlayRequested ||
      this.isSeeking ||
      this.isClockRunning ||
      this.audioIterator ||
      this.isDestroyed
    ) {
      return
    }
    if (this.audioSink) {
      // Starts the clock as soon as there is enough audio.
      void this.runAudio(this.audioSink, this.audioContext)
    } else {
      this.runClock(this.audioContext)
    }
  }

  private runClock(audioContext: AudioContext) {
    this.contextTimeAtClockStart = audioContext.currentTime
    this.isClockRunning = true
    // Music can go on with the screen off.
    if (this.videoTrack) this.screenWakeLock.request()
  }

  private stopClock() {
    this.timeAtClockStart = this.currentTime
    this.isClockRunning = false
    void this.audioIterator?.return()
    this.audioIterator = null
    this.audioNodes.forEach((node) => node.stop())
    this.audioNodes.clear()
  }

  private tick() {
    if (this.isDestroyed) return
    if (this.isClockRunning) {
      const time = this.currentTime
      if (time >= this.duration) {
        this.pause()
        this.ended = true
        this.emitTimeUpdate()
        this.callbacks.onEnded(this)
        return
      }
      if (performance.now() - this.lastTimeUpdateAt >= TIME_UPDATE_INTERVAL_MS) {
        this.emitTimeUpdate()
      }
      if (this.nextFrame && this.nextFrame.timestamp <= time + this.startTimestamp) {
        this.draw(this.nextFrame)
        this.nextFrame = null
        void this.advanceVideo()
      }
    }
  }

  private emitTimeUpdate() {
    this.lastTimeUpdateAt = performance.now()
    this.callbacks.onTimeUpdate(this)
  }

  private draw(frame: WrappedCanvas) {
    const context = this.canvas.getContext("2d")
    context?.clearRect(0, 0, this.canvas.width, this.canvas.height)
    context?.drawImage(frame.canvas, 0, 0, this.canvas.width, this.canvas.height)
  }

  /** Shows the frame at the given time and gets the one after it ready. */
  private async startVideo(time: number) {
    if (!this.videoSink) return
    const runId = ++this.videoRunId
    this.nextFrame = null
    void this.videoIterator?.return()
    const iterator = this.videoSink.canvases(time + this.startTimestamp)
    this.videoIterator = iterator
    try {
      const frame = (await iterator.next()).value
      if (runId !== this.videoRunId) return
      if (frame) this.draw(frame)
      // Don't wait for this one: a pending seek should be able to go first.
      void this.advanceVideo()
    } catch (error) {
      this.handleError(error, runId)
    }
  }

  /** Reads frames until there is one to show in the future, drawing late ones right away. */
  private async advanceVideo() {
    const iterator = this.videoIterator
    if (!iterator) return
    const runId = this.videoRunId
    try {
      while (true) {
        // On a busy machine, a skipped frame is far less noticeable than missing sound.
        while (this.isAudioRunningLow()) {
          await sleep(10)
          if (runId !== this.videoRunId) return
        }
        const frame = (await iterator.next()).value
        if (runId !== this.videoRunId || !frame) return
        const lag = this.currentTime + this.startTimestamp - frame.timestamp
        if (lag < 0) {
          this.nextFrame = frame
          return
        }
        this.draw(frame)
        if (lag > MAX_VIDEO_LAG_SECONDS && (await this.catchUp(frame.timestamp, runId))) return
      }
    } catch (error) {
      this.handleError(error, runId)
    }
  }

  // On machines that can't decode in real time, skip ahead instead of letting
  // the picture fall further and further behind the sound.
  private async catchUp(frameTimestamp: number, runId: number) {
    if (!this.packetSink || performance.now() - this.lastCatchUpAt < CATCH_UP_INTERVAL_MS) {
      return false
    }
    this.lastCatchUpAt = performance.now()
    const now = this.currentTime + this.startTimestamp
    const keyPacket = await this.packetSink.getKeyPacket(now, { metadataOnly: true })
    if (runId !== this.videoRunId) return true
    if (!keyPacket || keyPacket.timestamp <= frameTimestamp) return false
    void this.startVideo(keyPacket.timestamp - this.startTimestamp)
    return true
  }

  private isAudioRunningLow() {
    return (
      this.isClockRunning &&
      this.audioIterator !== null &&
      this.audioBufferedUntil - this.startTimestamp - this.currentTime < MIN_BUFFERED_AUDIO_SECONDS
    )
  }

  private async runAudio(audioSink: AudioBufferSink, audioContext: AudioContext) {
    const mediaStart = this.timeAtClockStart + this.startTimestamp
    const iterator = audioSink.buffers(mediaStart)
    this.audioIterator = iterator
    this.audioBufferedUntil = mediaStart
    const waiting: WrappedAudioBuffer[] = []

    const start = () => {
      this.runClock(audioContext)
      waiting.forEach((chunk) => this.scheduleAudio(chunk, mediaStart, audioContext))
    }

    try {
      for await (const chunk of iterator) {
        if (this.audioIterator !== iterator) return
        this.audioBufferedUntil = chunk.timestamp + chunk.duration

        if (this.isClockRunning) {
          this.scheduleAudio(chunk, mediaStart, audioContext)
        } else {
          waiting.push(chunk)
          if (this.audioBufferedUntil - mediaStart >= MIN_BUFFERED_AUDIO_SECONDS) start()
        }

        while (
          this.isClockRunning &&
          chunk.timestamp - this.startTimestamp - this.currentTime > AUDIO_LOOKAHEAD_SECONDS
        ) {
          await sleep(100)
          if (this.audioIterator !== iterator) return
        }
      }
      if (this.audioIterator !== iterator) return
      if (!this.isClockRunning) start()
      this.audioIterator = null
    } catch (error) {
      if (this.audioIterator === iterator) this.handleError(error, this.videoRunId)
    }
  }

  private scheduleAudio(
    { buffer, timestamp }: WrappedAudioBuffer,
    mediaStart: number,
    audioContext: AudioContext,
  ) {
    if (!this.gainNode) return
    // Align to the context's sample boundaries to prevent clicks between buffers.
    const { sampleRate } = audioContext
    const startsAt =
      Math.round((this.contextTimeAtClockStart + timestamp - mediaStart) * sampleRate) / sampleRate
    // Only play what is left of a buffer that is late, or that begins before a seek position.
    const offset = Math.max(audioContext.currentTime - startsAt, 0)
    if (offset >= buffer.duration) return

    const node = audioContext.createBufferSource()
    node.buffer = downmixToStereo(buffer)
    node.connect(this.gainNode)
    node.onended = () => this.audioNodes.delete(node)
    node.start(startsAt + offset, offset)
    this.audioNodes.add(node)
  }

  private handleError(error: unknown, runId: number) {
    // Outdated loops fail when their file gets closed, which is expected.
    if (this.isDestroyed || runId !== this.videoRunId) return
    this.pause()
    this.callbacks.onError(error)
  }
}
