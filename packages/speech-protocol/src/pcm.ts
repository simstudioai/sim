/** PCM16 samples as base64, for providers that take sound inside JSON. */
export function pcmToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * Converts a stream of PCM16 chunks from one sample rate to another by linear interpolation. It
 * keeps its place between chunks, so a stream cut into chunks comes out as it would whole. Positions
 * are counted in exact integer steps of `1 / toRate` input samples, so nothing drifts over hours.
 */
export function createResampler(
  fromRate: number,
  toRate: number
): (chunk: Int16Array) => Int16Array {
  if (fromRate === toRate) return (chunk) => chunk
  /** Where the next output sample falls, in `1 / toRate` steps from the start of the next chunk. */
  let position = 0
  /** The last sample of the chunk before, which a position just before 0 lies past. */
  let previous = 0
  return (chunk) => {
    const length = chunk.length
    if (length === 0) return new Int16Array(0)
    const lastPosition = (length - 1) * toRate
    const out = new Int16Array(Math.max(0, Math.floor((lastPosition - position) / fromRate) + 1))
    let written = 0
    for (; position <= lastPosition; position += fromRate) {
      const index = Math.floor(position / toRate)
      const fraction = (position - index * toRate) / toRate
      const from = index < 0 ? previous : chunk[index]
      out[written++] =
        fraction === 0 ? from : Math.round(from + (chunk[index + 1] - from) * fraction)
    }
    position -= length * toRate
    previous = chunk[length - 1]
    return written === out.length ? out : out.subarray(0, written)
  }
}

/** Sound whose loudest sample, out of 32,768, is below this holds no speech. */
export const SILENCE_PEAK = 160

/** The loudest sample of a chunk, out of 32,768; 0 for a chunk of nothing but zeros. */
export function loudestSample(samples: Int16Array): number {
  let loudest = 0
  for (let i = 0; i < samples.length; i += 1) {
    const level = Math.abs(samples[i])
    if (level > loudest) loudest = level
  }
  return loudest
}

/** Whether a chunk holds nothing a provider would answer. */
export function isSilent(samples: Int16Array): boolean {
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) >= SILENCE_PEAK) return false
  }
  return true
}

/** Float samples, as the Web Audio API gives them, as 16-bit signed PCM. */
export function floatTo16BitPCM(
  samples: Float32Array,
  into = new Int16Array(samples.length),
  at = 0
): Int16Array {
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    into[at + i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return into
}
