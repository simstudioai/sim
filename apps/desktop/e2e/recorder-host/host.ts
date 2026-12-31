/**
 * The desktop app's meeting recorder, run on its own and told what to do by its parent process.
 * It records against whatever server it is pointed at, as whoever's cookies it is given.
 */
import type { Session } from 'electron'
import { createMeetingService, type MeetingService } from '@/main/meetings/service'
import type { CaptureEvent } from '@/shared/meeting-capture'
import { listening, page } from './capture-window'
import { advance, setEpoch, settle, takeOverTime } from './virtual-time'

interface Init {
  origin: string
  cookie: string
  userDataPath: string
  /** What this Mac's clock says now. */
  nowMs: number
}

let service: MeetingService
let requests = 0
const isBusy = () => requests > 0

function open({ origin, cookie, userDataPath, nowMs }: Init): void {
  setEpoch(nowMs)
  const fetchAsSession = async (url: string, init: RequestInit = {}): Promise<Response> => {
    requests += 1
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init.headers)), cookie },
      })
      // Read whole, since a request is not over once its headers have come.
      const body = await response.arrayBuffer()
      const { status, headers } = response
      return new Response(body, { status, headers })
    } finally {
      requests -= 1
    }
  }
  service = createMeetingService({
    userDataPath,
    origin: () => origin,
    appSession: () => ({ fetch: fetchAsSession }) as unknown as Session,
    accountDataAvailable: () => true,
    readOrganizationId: async () => null,
    readOrganizations: async () => [],
    askConsent: async () => true,
    postNotice: async () => undefined,
    onRecording: () => {},
    onAccess: () => {},
    onSettled: () => {},
    onTranscript: () => {},
    microphone: () => null,
    onMicrophones: () => {},
    takeSpeakerTurns: () => [],
  })
  service.start()
}

const commands = {
  open,
  advance: (ms: number) => advance(ms, isBusy),
  settle: () => settle(isBusy),
  hear: (event: CaptureEvent) => page.onEvent(event),
  isListening: () => listening,
  openSpeechSession: (track: 'me' | 'others') => page.openSpeechSession(track),
  record: (organizationId: string, takeover: boolean) =>
    service.record({ organizationId, takeover }),
  pause: () => service.pause(),
  resume: () => service.resume(),
  stop: () => service.stop(),
  recording: () => service.getRecording(),
}

type RecorderCommand = keyof typeof commands

takeOverTime()
process.on(
  'message',
  async ({ id, command, args }: { id: number; command: RecorderCommand; args: unknown[] }) => {
    try {
      const run = commands[command] as (...args: unknown[]) => unknown
      process.send?.({ id, result: (await run(...args)) ?? null })
    } catch (error) {
      process.send?.({ id, error: String(error instanceof Error ? error.stack : error) })
    }
  }
)
process.on('disconnect', () => process.exit())
