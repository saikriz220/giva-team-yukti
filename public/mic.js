class Microphone extends AudioWorkletProcessor {
  ratio = sampleRate / 16000
  position = 0
  sum = 0
  count = 0
  samples = new Int16Array(1600)
  index = 0

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (const sample of channel) {
      this.sum += sample
      this.count++
      this.position++
      if (this.position < this.ratio) continue
      this.position -= this.ratio
      const average = Math.max(-1, Math.min(1, this.sum / this.count))
      this.samples[this.index++] = Math.round(average * (average >= 0 ? 32767 : 32768))
      this.sum = 0
      this.count = 0
      if (this.index === this.samples.length) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer])
        this.samples = new Int16Array(1600)
        this.index = 0
      }
    }
    return true
  }
}

registerProcessor('microphone', Microphone)
