// Web Audio only knows how to mix 1, 2, 4 and 6 channels down to stereo. For any
// other layout, such as 7.1, it just drops every channel after the second one,
// and the dialogue in the center channel with it.
const CHANNELS_MIXED_BY_WEB_AUDIO = [1, 2, 4, 6]
const SIDE_GAIN = Math.SQRT1_2

type StereoGains = [left: number, right: number]

const FRONT: StereoGains[] = [
  [1, 0],
  [0, 1],
  [SIDE_GAIN, SIDE_GAIN],
]
const LEFT: StereoGains = [SIDE_GAIN, 0]
const RIGHT: StereoGains = [0, SIDE_GAIN]
const BOTH: StereoGains = [0.5, 0.5]
const LFE: StereoGains = [0, 0]

const LAYOUTS: Record<number, StereoGains[]> = {
  3: FRONT, // 3.0
  5: [...FRONT, LEFT, RIGHT], // 5.0
  7: [...FRONT, LFE, BOTH, LEFT, RIGHT], // 6.1
  8: [...FRONT, LFE, LEFT, RIGHT, LEFT, RIGHT], // 7.1
}

export const downmixToStereo = (buffer: AudioBuffer): AudioBuffer => {
  const layout = LAYOUTS[buffer.numberOfChannels]
  if (CHANNELS_MIXED_BY_WEB_AUDIO.includes(buffer.numberOfChannels) || !layout) {
    return buffer
  }

  const { length, sampleRate } = buffer
  const stereo = new AudioBuffer({ length, sampleRate, numberOfChannels: 2 })
  for (const side of [0, 1]) {
    const output = stereo.getChannelData(side)
    layout.forEach((gains, channel) => {
      const gain = gains[side]
      if (gain === 0) return
      const samples = buffer.getChannelData(channel)
      for (let i = 0; i < length; i++) {
        output[i] += samples[i] * gain
      }
    })
  }
  return stereo
}
