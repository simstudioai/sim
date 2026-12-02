import { existsSync, readdirSync, readFileSync } from 'node:fs'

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
export function reapCommandProcesses(leaderPid: number, marker: string): void {
  if (!existsSync('/proc')) return
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    let killed = 0
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      const pid = Number(name)
      if (pid === process.pid) continue
      let stat: string
      let environment: Buffer
      try {
        stat = readFileSync(`/proc/${name}/stat`, 'utf8')
        environment = readFileSync(`/proc/${name}/environ`)
      } catch {
        continue
      }
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      if (fields[0] === 'Z') continue
      const carried = markerOf(environment)
      const belongs =
        carried === marker ||
        (carried === null && (Number(fields[2]) === leaderPid || Number(fields[3]) === leaderPid))
      if (!belongs) continue
      try {
        process.kill(pid, 'SIGKILL')
        killed += 1
      } catch {}
    }
    if (killed === 0) return
  }
}
