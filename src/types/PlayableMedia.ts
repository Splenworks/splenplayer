// The part of HTMLVideoElement that the player UI relies on. A native <video>
// element satisfies it as is, and MediabunnyPlayer implements it for files the
// browser can't decode by itself, so the controls work the same with either.
export interface PlayableMedia {
  currentTime: number
  volume: number
  readonly duration: number
  readonly paused: boolean
  readonly ended: boolean
  readonly videoWidth: number
  readonly videoHeight: number
  // Missing when the player only supports normal speed.
  playbackRate?: number
  defaultPlaybackRate?: number
  play: () => Promise<void>
  pause: () => void
}
