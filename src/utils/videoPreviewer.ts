import {
  ALL_FORMATS,
  BlobSource,
  CanvasSink,
  EncodedPacketSink,
  Input,
  type EncodedPacket,
} from "mediabunny"
import { canDecode } from "./mediabunnyPlayer"
import { addMissingMkvIndex } from "./mkvIndex"

const MIN_BREAK_MS = 50
const TIMESTAMPS_ONLY = { metadataOnly: true }

interface OpenedVideo {
  input: Input
  packetSink: EncodedPacketSink
  canvasSink: CanvasSink
  startTimestamp: number
}

const openVideo = async (
  file: File,
  maxWidth: number,
  maxHeight: number,
): Promise<OpenedVideo | null> => {
  const indexedFile = await addMissingMkvIndex(file).catch(() => null)
  const input = new Input({ source: new BlobSource(indexedFile ?? file), formats: ALL_FORMATS })
  const track = (await input.canRead()) ? await input.getPrimaryVideoTrack() : null
  if (!track || !(await canDecode(track))) {
    input.dispose()
    return null
  }
  const width = await track.getDisplayWidth()
  const height = await track.getDisplayHeight()
  const scale = Math.min(maxWidth / width, maxHeight / height)
  return {
    input,
    packetSink: new EncodedPacketSink(track),
    canvasSink: new CanvasSink(track, {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      fit: "fill",
      poolSize: 1,
    }),
    startTimestamp: Math.max(await input.getFirstTimestamp(), 0),
  }
}

/** Draws small pictures of a video at any time of it. */
export class VideoPreviewer {
  private readonly canvas: HTMLCanvasElement
  private readonly onPicture: () => void
  private readonly openedVideo: Promise<OpenedVideo | null>

  private wantedTime: number | null = null
  private isRunning = false
  private isDestroyed = false
  private keyTimestamp: number | null = null
  private drawnTimestamp: number | null = null

  /** The size of the canvas is the largest one that pictures can have. */
  constructor(file: File, canvas: HTMLCanvasElement, onPicture: () => void) {
    this.canvas = canvas
    this.onPicture = onPicture
    this.openedVideo = openVideo(file, canvas.width, canvas.height).catch((error: unknown) => {
      console.error("Failed to open a file for previews:", error)
      return null
    })
  }

  show(time: number) {
    this.wantedTime = time
    if (!this.isRunning) void this.run()
  }

  destroy() {
    this.isDestroyed = true
    void this.openedVideo.then((video) => video?.input.dispose())
  }

  // The mouse moves faster than pictures can be decoded, so only the latest time counts.
  private async run() {
    this.isRunning = true
    try {
      const video = await this.openedVideo
      while (video && this.wantedTime !== null && !this.isDestroyed) {
        const timestamp = this.wantedTime + video.startTimestamp
        this.wantedTime = null
        const startedAt = performance.now()
        await this.drawKeyFrame(video, timestamp)
        // Large pictures take long to decode, and the player needs the time more.
        const breakMs = Math.max(MIN_BREAK_MS, performance.now() - startedAt)
        await new Promise((resolve) => setTimeout(resolve, breakMs))
        // The exact picture can take even longer, so wait for the mouse to stop.
        if (this.wantedTime !== null) continue
        await this.draw(video, await video.packetSink.getPacket(timestamp, TIMESTAMPS_ONLY))
      }
    } catch (error) {
      if (!this.isDestroyed) console.error("Failed to draw a preview:", error)
    } finally {
      this.isRunning = false
    }
  }

  /** Key frames are quick to decode, but they can be several seconds apart. */
  private async drawKeyFrame(video: OpenedVideo, timestamp: number) {
    const packet = await video.packetSink.getKeyPacket(timestamp, TIMESTAMPS_ONLY)
    // Otherwise, the picture that is there already is at least as close.
    if (!packet || packet.timestamp === this.keyTimestamp) return
    await this.draw(video, packet)
    this.keyTimestamp = packet.timestamp
  }

  private async draw({ canvasSink }: OpenedVideo, packet: EncodedPacket | null) {
    if (!packet || packet.timestamp === this.drawnTimestamp) return
    const picture = (await canvasSink.getCanvas(packet.timestamp))?.canvas
    if (!picture || this.isDestroyed) return
    this.canvas.width = picture.width
    this.canvas.height = picture.height
    this.canvas.getContext("2d")?.drawImage(picture, 0, 0)
    this.drawnTimestamp = packet.timestamp
    this.onPicture()
  }
}
