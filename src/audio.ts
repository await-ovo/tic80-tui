export interface AudioMeter {
  readonly level: number
  push(pcm: Buffer): void
  reset(): void
}

/** Compute a smoothed 0..1 RMS level from 44.1 kHz s16le stereo PCM chunks. */
export function createAudioMeter(): AudioMeter {
  let level = 0
  return {
    get level() {
      return level
    },
    push(pcm: Buffer) {
      let sum = 0
      const samples = Math.min(pcm.length >> 1, 256)
      for (let i = 0; i < samples; i++) {
        const v = pcm.readInt16LE(i * 2) / 32768
        sum += v * v
      }
      const rms = samples > 0 ? Math.sqrt(sum / samples) : 0
      level = Math.min(1, Math.max(level * 0.65, rms * 2.8))
    },
    reset() {
      level = 0
    },
  }
}
