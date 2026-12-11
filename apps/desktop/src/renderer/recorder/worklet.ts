/** Runs on the audio thread, where nothing is shared with the page's own modules. */

/** The part of the audio thread's global scope used here, which TypeScript's DOM types lack. */
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void

/** A quarter of a second at 16 kHz. */
const CHUNK_SAMPLES = 4_000

/** Posts the sound it is given as mono PCM16, a chunk at a time. */
class PcmProcessor extends AudioWorkletProcessor {
  private chunk = new Int16Array(CHUNK_SAMPLES)
  private filled = 0

  constructor() {
    super()
    // Asked as its sound stops, so what it was still gathering goes out too.
    this.port.onmessage = () => {
      if (this.filled > 0) {
        const rest = this.chunk.slice(0, this.filled)
        this.port.postMessage(rest, [rest.buffer])
        this.filled = 0
      }
      this.port.postMessage('flushed')
    }
  }

  process([channels]: Float32Array[][]): boolean {
    const length = channels[0]?.length ?? 0
    for (let i = 0; i < length; i += 1) {
      let sum = 0
      for (const channel of channels) sum += channel[i]
      const sample = Math.max(-1, Math.min(1, sum / channels.length))
      this.chunk[this.filled++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff
      if (this.filled === CHUNK_SAMPLES) {
        this.port.postMessage(this.chunk, [this.chunk.buffer])
        this.chunk = new Int16Array(CHUNK_SAMPLES)
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('pcm', PcmProcessor)
