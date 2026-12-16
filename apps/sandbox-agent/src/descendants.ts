import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'

/**
 * Environment variable the agent sets on every reaped command, carrying its processKey. It is how
 * a descendant that left the command's session and process group is still recognized.
 */
export const COMMAND_MARKER_ENV = 'SIM_AGENT_COMMAND_KEY'

const MARKER_PREFIX = Buffer.from(`${COMMAND_MARKER_ENV}=`)
const MAX_SWEEPS = 5

/** The command marker in a process's environment block, or null when it carries none. */
function markerOf(environment: Buffer): string | null {
  let start = environment.indexOf(MARKER_PREFIX)
  while (start > 0 && environment[start - 1] !== 0) {
    start = environment.indexOf(MARKER_PREFIX, start + 1)
  }
  if (start < 0) return null
  const valueStart = start + MARKER_PREFIX.byteLength
  const end = environment.indexOf(0, valueStart)
  return environment.subarray(valueStart, end < 0 ? undefined : end).toString('utf8')
}

/**
 * SIGKILLs every process that belongs to the command led by `leaderPid` (already killed as a
 * group by the caller), so a session command settles like E2B's, whose PID-namespace launcher
 * takes every descendant down with it. Without a PID namespace (`unshare` needs CAP_SYS_ADMIN,
 * which Pod Security "baseline" forbids) a process belongs to the command when:
 * - its environment carries this command's marker, which covers `sleep 999 &`, double forks and
 *   `setsid`; or
 * - it carries no marker but its session or process group is the command's.
 *
 * A process carrying another command's marker is never touched, even if the leader's pid was
 * reused for it. Sweeps repeat while they find anything, since a dying process may fork.
 *
 * Reading another process's environment needs ptrace read access: the same uid, or
 * CAP_SYS_PTRACE, which the pod drops. So the root daemon sweeps root's processes and the file
 * worker repeats the sweep as the sandbox user; an unreadable process is matched by session and
 * group alone. A setuid program the user runs (`ping`, `sudo`) is not readable by either.
 *
 * Accepted gap: a descendant that both clears its environment (`env -i`) and leaves the session
 * (`setsid`) is not found. It can only affect the caller's own session and ends with the
 * sandbox's lifetime or the pod. Without `/proc` (a developer machine) only the group kill applies.
 */
export async function reapCommandProcesses(leaderPid: number, marker: string): Promise<void> {
  if (!existsSync('/proc')) return
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name)).map(Number)
    const killed = await Promise.all(
      pids.map((pid) => pid !== process.pid && killIfBelongs(pid, leaderPid, marker))
    )
    if (!killed.includes(true)) return
  }
}

/** SIGKILLs `pid` when it belongs to the command; true when it was killed. */
async function killIfBelongs(pid: number, leaderPid: number, marker: string): Promise<boolean> {
  let fields: string[]
  try {
    // `stat` first, so a zombie (most of what a sweep after a group kill finds) costs no
    // environment read.
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    if (fields[0] === 'Z') return false
  } catch {
    return false
  }
  // An environment this sweep may not read carries no marker it can see, so the process is
  // matched by session and group alone.
  const environment = await readFile(`/proc/${pid}/environ`).catch(() => null)
  const carried = environment ? markerOf(environment) : null
  const belongs =
    carried === marker ||
    (carried === null && (Number(fields[2]) === leaderPid || Number(fields[3]) === leaderPid))
  if (!belongs) return false
  try {
    process.kill(pid, 'SIGKILL')
    return true
  } catch {
    return false
  }
}
