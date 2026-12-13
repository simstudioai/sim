/**
 * Takes over this process's clock and timers, so that hours pass only when they are told to and
 * everything the recorder does in them still happens, in order, against a real server.
 */
interface Timer {
  id: number
  at: number
  run: () => void
  everyMs: number | null
}

const setRealImmediate = globalThis.setImmediate
const RealDate = globalThis.Date

const timers = new Map<number, Timer>()
let nextId = 1
let now = 0
let epoch = RealDate.now()

/** The system clock's zero, which is wrong on a Mac whose clock is. */
export function setEpoch(ms: number): void {
  epoch = ms - now
}

/** A timer as Node has it, which its own `fetch` relies on. */
class VirtualTimer {
  constructor(
    private readonly id: number,
    private readonly delayMs: number
  ) {}

  refresh(): this {
    const timer = timers.get(this.id)
    if (timer) timer.at = now + this.delayMs
    return this
  }

  ref(): this {
    return this
  }

  unref(): this {
    return this
  }

  [Symbol.toPrimitive](): number {
    return this.id
  }
}

function add(run: () => void, ms: number, repeats: boolean): VirtualTimer {
  const id = nextId++
  const delayMs = Math.max(ms, 1)
  timers.set(id, { id, at: now + delayMs, run, everyMs: repeats ? delayMs : null })
  return new VirtualTimer(id, delayMs)
}

const remove = (timer: unknown) => void timers.delete(Number(timer))

export function takeOverTime(): void {
  class VirtualDate extends RealDate {
    constructor(...args: [] | [number | string | Date]) {
      if (args.length === 0) super(epoch + now)
      else super(...args)
    }
    static now(): number {
      return epoch + now
    }
  }
  Object.assign(globalThis, {
    Date: VirtualDate,
    setTimeout: (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
      add(() => run(...args), ms, false),
    setInterval: (run: () => void, ms: number) => add(run, ms, true),
    clearTimeout: remove,
    clearInterval: remove,
  })
  performance.now = () => now
}

/** Node's names for a file being read, written or closed. Closing has one of its own. */
const DISK_WORK = /^(FSReq|CloseReq)/

/** Finishes once nothing is being asked of the network or the disk. */
export async function settle(isBusy: () => boolean): Promise<void> {
  for (let quiet = 0; quiet < 5; ) {
    await new Promise((resolve) => setRealImmediate(resolve))
    const onDisk = process.getActiveResourcesInfo().some((name) => DISK_WORK.test(name))
    quiet = isBusy() || onDisk ? 0 : quiet + 1
  }
}

export async function advance(ms: number, isBusy: () => boolean): Promise<void> {
  const until = now + ms
  for (;;) {
    const [next] = [...timers.values()].sort((a, b) => a.at - b.at || a.id - b.id)
    if (!next || next.at > until) break
    now = Math.max(now, next.at)
    if (next.everyMs === null) timers.delete(next.id)
    else next.at = now + next.everyMs
    next.run()
    await settle(isBusy)
  }
  now = until
  await settle(isBusy)
}
