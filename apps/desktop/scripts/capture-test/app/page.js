const bridge = window.captureTest
const RAW_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }

const element = (id) => document.getElementById(id)
const wait = (ms) => scheduler.postTask(() => {}, { delay: ms })
const round = (value) => Number(value.toFixed(5))

/** Shows one screen and resolves with the label of the button pressed. */
function ask(title, text, buttons) {
  element('title').textContent = title
  element('text').textContent = text
  element('buttons').replaceChildren()
  return new Promise((resolve) => {
    for (const label of buttons) {
      const button = document.createElement('button')
      button.textContent = label
      button.onclick = () => resolve(label)
      element('buttons').append(button)
    }
  })
}

function show(title, text) {
  void ask(title, text, [])
}

function showResult(result) {
  element('output').hidden = false
  element('output').textContent = JSON.stringify(result, null, 2)
}

/**
 * Counts the audio a track really delivers. An AudioContext would not do: it runs on its own
 * clock and plays zeros for a track that delivers nothing.
 */
function meter(track) {
  // Chromium cannot read a track that has ended, and macOS ends one it will not let the app hear.
  if (track.readyState === 'ended') {
    return { stop: async () => ({ ended: true, samples: 0, nonZero: 0, peak: 0, rms: 0 }) }
  }
  const started = performance.now()
  const counts = { chunks: 0, samples: 0, nonZero: 0, peak: 0, squares: 0, firstChunkMs: null }
  const seconds = []
  let format = null
  const copy = track.clone()
  const reader = new MediaStreamTrackProcessor({ track: copy }).readable.getReader()
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      counts.firstChunkMs ??= Math.round(performance.now() - started)
      format = { sampleRate: value.sampleRate, channels: value.numberOfChannels }
      const samples = new Float32Array(value.numberOfFrames)
      value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' })
      value.close()
      counts.chunks += 1
      counts.samples += samples.length
      const second = Math.floor((performance.now() - started) / 1000)
      seconds[second] = (seconds[second] ?? 0) + samples.length
      for (const sample of samples) {
        if (sample !== 0) counts.nonZero += 1
        counts.peak = Math.max(counts.peak, Math.abs(sample))
        counts.squares += sample * sample
      }
    }
  })().catch((error) => ({ error: String(error) }))
  return {
    async stop() {
      await reader.cancel().catch(() => {})
      copy.stop()
      const failure = await reading
      return {
        chunks: counts.chunks,
        samples: counts.samples,
        nonZero: counts.nonZero,
        peak: round(counts.peak),
        rms: round(Math.sqrt(counts.squares / Math.max(1, counts.samples))),
        firstChunkMs: counts.firstChunkMs,
        ...format,
        samplesPerSecond: Array.from(seconds, (count) => count ?? 0),
        ...(failure ?? {}),
      }
    },
  }
}

async function measure(track, ms, { speak = false } = {}) {
  if (speak) await bridge.speak(true)
  const running = meter(track)
  await wait(ms)
  const result = await running.stop()
  if (speak) await bridge.speak(false)
  return result
}

const stopAll = (stream) => {
  for (const track of stream?.getTracks() ?? []) track.stop()
}

async function openCallAudio(method) {
  await bridge.setMethod(method)
  const stream = await navigator.mediaDevices.getDisplayMedia({
    audio: RAW_AUDIO,
    video: method !== 'audio-only',
  })
  for (const track of stream.getVideoTracks()) track.stop()
  return stream
}

const openMic = (echoCancellation) =>
  navigator.mediaDevices.getUserMedia({
    audio: { ...RAW_AUDIO, echoCancellation, channelCount: 1 },
  })

/** One way of asking for call audio: whether it is accepted, and what it then delivers. */
async function tryMethod(method) {
  const started = performance.now()
  let stream
  try {
    stream = await openCallAudio(method)
    const [track] = stream.getAudioTracks()
    if (!track) return { accepted: 'yes, but with no audio track' }
    const atOpen = { readyState: track.readyState, muted: track.muted }
    const result = {
      accepted: 'yes',
      openedAfterMs: Math.round(performance.now() - started),
      atOpen,
      withNothingPlaying: await measure(track, 3000),
      whilePlaying: await measure(track, 5000, { speak: true }),
    }
    result.atEnd = { readyState: track.readyState, muted: track.muted }
    result.verdict =
      result.whilePlaying.nonZero > 0
        ? 'CAPTURES SOUND'
        : result.whilePlaying.samples > 0
          ? 'delivers samples, but only silence'
          : 'delivers nothing'
    return result
  } catch (error) {
    return { accepted: `no: ${error.name}: ${error.message}`, verdict: 'refused' }
  } finally {
    stopAll(stream)
  }
}

const PROMPTS = [
  'Nothing',
  'Microphone',
  'System audio recording only',
  'Screen recording (or screen and audio)',
  'Several of these',
]

async function methodStep(method, title, text) {
  const choice = await ask(title, text, ['Start', 'Skip'])
  if (choice === 'Skip') return false
  for (;;) {
    show(title, 'Answer any macOS prompt. This takes about ten seconds, and the Mac will speak.')
    const result = await tryMethod(method)
    showResult(result)
    const answer = await ask(title, `Result: ${result.verdict}\n\nWhat did macOS ask for?`, PROMPTS)
    await bridge.report({ title, answer, result })
    if (result.verdict === 'CAPTURES SOUND') return true
    const next = await ask(
      title,
      'No sound was captured. If a prompt was still open during the test, try again now that you have answered it.',
      ['Try again', 'Continue']
    )
    if (next === 'Continue') return false
  }
}

async function echoStep() {
  const title = 'Echo cancellation'
  await ask(
    title,
    'Stay quiet. The Mac will speak three times. Use its own speakers, not headphones.',
    ['Start']
  )
  const result = {}
  for (const [name, setting] of [
    ['off', false],
    ['on', true],
    ['all', 'all'],
  ]) {
    show(title, `Stay quiet. Testing with echo cancellation "${name}".`)
    let stream
    try {
      stream = await openMic(setting)
      const [track] = stream.getAudioTracks()
      await measure(track, 1000)
      const quiet = await measure(track, 2000)
      const speaking = await measure(track, 6000, { speak: true })
      result[name] = {
        quietRms: quiet.rms,
        speakingRms: speaking.rms,
        timesLouder: round(speaking.rms / Math.max(quiet.rms, 0.00001)),
        appliedSetting: track.getSettings().echoCancellation,
        samples: speaking.samples,
      }
    } catch (error) {
      result[name] = `${error.name}: ${error.message}`
    } finally {
      stopAll(stream)
    }
    await wait(500)
  }
  showResult(result)
  await bridge.report({ title, result })
}

/** Runs both tracks until `until` resolves, reporting what each delivered, second by second. */
async function bothTracks(method, until) {
  const events = []
  const started = performance.now()
  const note = (what) => events.push({ what, atMs: Math.round(performance.now() - started) })
  navigator.mediaDevices.ondevicechange = () => note('device change')
  const streams = []
  try {
    const call = await openCallAudio(method)
    streams.push(call)
    const mic = await openMic('all')
    streams.push(mic)
    const tracks = { call: call.getAudioTracks()[0], mic: mic.getAudioTracks()[0] }
    for (const [name, track] of Object.entries(tracks)) {
      for (const event of ['ended', 'mute', 'unmute']) {
        track.addEventListener(event, () => note(`${name} ${event}`))
      }
    }
    await bridge.speak(true)
    const meters = { call: meter(tracks.call), mic: meter(tracks.mic) }
    const wallStart = Date.now()
    await until()
    await bridge.speak(false)
    const result = {
      events,
      secondsByWallClock: round((Date.now() - wallStart) / 1000),
      secondsByPageClock: round((performance.now() - started) / 1000),
    }
    for (const [name, running] of Object.entries(meters)) {
      const { samplesPerSecond, ...counts } = await running.stop()
      const track = tracks[name]
      result[name] = {
        ...counts,
        readyState: track.readyState,
        device: track.label,
        samplesPerSecond,
      }
      result[`${name}AfterReopening`] =
        track.readyState === 'live' ? 'not needed' : await reopened(name, method, streams)
    }
    return result
  } catch (error) {
    return { failed: `${error.name}: ${error.message}`, events }
  } finally {
    navigator.mediaDevices.ondevicechange = null
    await bridge.speak(false)
    for (const stream of streams) stopAll(stream)
  }
}

async function reopened(name, method, streams) {
  const stream = await (name === 'call' ? openCallAudio(method) : openMic('all'))
  streams.push(stream)
  return measure(stream.getAudioTracks()[0], 3000, { speak: true })
}

async function bothStep(method, title, text, until) {
  if ((await ask(title, text, ['Start', 'Skip'])) === 'Skip') return
  show(title, text)
  const result = await bothTracks(method, until)
  result.power = await bridge.power()
  showResult(result)
  await bridge.report({ title, result })
}

async function runFull() {
  const audioOnly = await methodStep(
    'audio-only',
    '1. Call audio, asking for audio only',
    'This asks macOS for the sound of other apps, without asking for any picture.\n\nRead the prompt before you allow it.'
  )
  const ownWindow = await methodStep(
    'own-window',
    '2. Call audio, also asking for this window’s picture',
    'The same, but the request includes a picture of this window (which is thrown away at once).'
  )
  const screen =
    !audioOnly &&
    !ownWindow &&
    (await methodStep(
      'screen',
      '3. Call audio, also asking for the screen’s picture',
      'Neither way worked, so this tries the way Electron’s examples do. macOS will probably ask for Screen Recording.'
    ))
  await echoStep()

  const method = audioOnly ? 'audio-only' : ownWindow ? 'own-window' : screen ? 'screen' : null
  if (method) {
    await bothStep(
      method,
      'Both tracks at once',
      'Speak normally for ten seconds while the Mac is also speaking.',
      () => wait(10_000)
    )
    await bothStep(
      method,
      'Switching to AirPods',
      'Press Start, then connect your AirPods and make them the sound input and output. Speak for ten seconds, then press Finished.',
      () =>
        ask('Switching to AirPods', 'Connect them, speak for ten seconds, then press Finished.', [
          'Finished',
        ])
    )
    await bothStep(
      method,
      'Sleep and wake',
      'Press Start, then choose Apple menu > Sleep. Wait a minute, wake the Mac, speak for ten seconds, then press Finished.',
      () =>
        ask(
          'Sleep and wake',
          'Apple menu > Sleep. Wake it after a minute, speak for ten seconds, then press Finished.',
          ['Finished']
        )
    )
  }
  await ask('Done', 'Thank you. The report is in the terminal.', ['Close'])
  await bridge.done()
}

async function runDenied() {
  const text = 'Click Don’t Allow on every macOS prompt.'
  await methodStep('audio-only', 'Denied: audio only', text)
  await methodStep('own-window', 'Denied: with this window’s picture', text)
  await ask('Done', 'Thank you. The report is in the terminal.', ['Close'])
  await bridge.done()
}

/** Checks the app without opening any audio: the main process refuses every request in this mode. */
window.runCheck = async () => {
  for (const method of ['audio-only', 'own-window']) {
    await bridge.setMethod(method)
    const outcome = await navigator.mediaDevices
      .getDisplayMedia({ audio: RAW_AUDIO, video: method !== 'audio-only' })
      .then((stream) => {
        stopAll(stream)
        return 'granted'
      })
      .catch((error) => `${error.name}: ${error.message}`)
    await bridge.report({ title: `Check: ${method}`, result: { refusedWith: outcome } })
  }
  await bridge.report({
    title: 'Check: page',
    result: {
      secureContext: window.isSecureContext,
      trackProcessor: typeof MediaStreamTrackProcessor,
      echoCancellation: JSON.stringify(
        navigator.mediaDevices.getSupportedConstraints().echoCancellation
      ),
    },
  })
  await bridge.done()
}

bridge.mode().then((mode) => {
  if (mode === 'full') return runFull()
  if (mode === 'denied') return runDenied()
})
