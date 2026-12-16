import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildShellLaunch,
  detectShell,
  localeEnv,
  ShellIntegrationParser,
  type ShellMarker,
} from '@/main/terminal/shell-integration'

const NONCE = 'testnonce'

/**
 * Whether bash can run a temp home's startup files here. The generated rc reads /etc/profile as a
 * macOS login shell does, and on some CI images an interactive shell's /etc/profile moves HOME or never
 * returns, so a temp home's files would never run whatever the rc did.
 */
function bashKeepsHome(): boolean {
  if (!existsSync('/bin/bash')) return false
  const home = mkdtempSync(join(tmpdir(), 'sim-shell-home-'))
  const result = spawnSync(
    '/bin/bash',
    ['-i', '-c', '[ -r /etc/profile ] && . /etc/profile >/dev/null 2>&1; printf %s "$HOME"'],
    { env: { PATH: '/usr/bin:/bin', HOME: home }, input: '', encoding: 'utf8' }
  )
  return result.stdout === home
}
const BASH_KEEPS_HOME = bashKeepsHome()

function osc(body: string): string {
  return `\u001b]633;${body}\u0007`
}

describe('ShellIntegrationParser', () => {
  it('extracts command lifecycle markers and strips them from the display stream', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const { text, markers } = parser.parse(
      `${osc(`E;npm test;${NONCE}`)}${osc(`C;${NONCE}`)}output here${osc(`D;0;${NONCE}`)}`
    )

    expect(text).toBe('output here')
    expect(markers).toEqual([
      { kind: 'command-line', command: 'npm test' },
      { kind: 'output-start' },
      { kind: 'output-end', exitCode: 0 },
    ])
  })

  it('ignores markers carrying the wrong nonce', () => {
    const parser = new ShellIntegrationParser(NONCE)
    // A file rendered with `cat` can contain a literal finish sequence. Acting
    // on it would hand the agent a fabricated exit code, so it must be inert.
    const { markers } = parser.parse(`BEFORE${osc('D;0;attacker')}AFTER`)

    expect(markers).toEqual([])
  })

  it('still removes forged sequences from the display stream', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const { text } = parser.parse(`BEFORE${osc('D;0;attacker')}AFTER`)

    expect(text).toBe('BEFOREAFTER')
  })

  it('reassembles sequences split across chunks', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const full = `hello${osc(`D;7;${NONCE}`)}world`
    const split = full.length - 8

    const first = parser.parse(full.slice(0, split))
    const second = parser.parse(full.slice(split))

    expect(first.markers).toEqual([])
    expect(second.markers).toEqual([{ kind: 'output-end', exitCode: 7 }])
    expect(first.text + second.text).toBe('helloworld')
  })

  it('unescapes semicolons and newlines in command lines', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const { markers } = parser.parse(osc(`E;echo a\\x3bb\\x0ac;${NONCE}`))

    expect(markers).toEqual([{ kind: 'command-line', command: 'echo a;b\nc' }])
  })

  it('tracks the working directory', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const { markers } = parser.parse(osc(`P;Cwd=/tmp/some dir;${NONCE}`))

    expect(markers).toEqual([{ kind: 'cwd', cwd: '/tmp/some dir' }])
  })

  it('reads an escaped backslash as one, so a Windows cwd survives intact', () => {
    const parser = new ShellIntegrationParser(NONCE)
    // A folder named x3b: its escaped form must not decode the `\x3b` into a `;`.
    const { markers } = parser.parse(osc(`P;Cwd=C:\\\\Users\\\\x3b;${NONCE}`))

    expect(markers).toEqual([{ kind: 'cwd', cwd: 'C:\\Users\\x3b' }])
  })

  it("recognises the startup marker sent before the user's startup files", () => {
    const parser = new ShellIntegrationParser(NONCE)
    const { text, markers } = parser.parse(`${osc(`SimStartup;${NONCE}`)}loading`)

    expect(text).toBe('loading')
    expect(markers).toEqual([{ kind: 'startup' }])
  })

  it('accepts ST as well as BEL as a terminator', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const { text, markers } = parser.parse(`a\u001b]633;A;${NONCE}\u001b\\b`)

    expect(text).toBe('ab')
    expect(markers).toEqual([{ kind: 'prompt-start' }])
  })

  it('releases an unterminated sequence rather than buffering without bound', () => {
    const parser = new ShellIntegrationParser(NONCE)
    const runaway = `\u001b]633;${'x'.repeat(9000)}`
    const { text } = parser.parse(runaway)

    expect(text).toBe(runaway)
  })
})

describe('detectShell', () => {
  it('recognises Windows shells by their executable names', () => {
    expect(detectShell('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('pwsh')
    expect(detectShell('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.exe')).toBe(
      'powershell'
    )
    expect(detectShell('C:\\Program Files\\Git\\bin\\bash.exe')).toBe('bash')
    expect(detectShell('C:\\Windows\\System32\\cmd.exe')).toBeNull()
  })
})

/**
 * The generated startup files run in a real shell, with the user's own files standing in as a
 * temp home whose startup prints a line. The startup marker has to reach the terminal before that
 * line, and only from the interactive shell the terminal runs.
 */
describe('startup marker', () => {
  const STARTUP = `\u001b]633;SimStartup;${NONCE}\u0007`

  function userHome(rcFile: string): string {
    const home = mkdtempSync(join(tmpdir(), 'sim-shell-home-'))
    writeFileSync(join(home, rcFile), 'echo user-startup\n')
    return home
  }

  it.skipIf(!existsSync('/bin/zsh'))(
    "zsh sends it before the user's files, interactively only",
    () => {
      const home = userHome('.zshrc')
      const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home }
      const launch = buildShellLaunch('zsh', mkdtempSync(join(tmpdir(), 'sim-zsh-')), NONCE, env)
      const run = (args: string[]) =>
        spawnSync('/bin/zsh', args, { env: { ...env, ...launch.env }, encoding: 'utf8' }).stdout

      const interactive = run([...launch.args, '-i', '-c', 'true'])
      expect(interactive.indexOf(STARTUP)).toBeGreaterThanOrEqual(0)
      expect(interactive.indexOf(STARTUP)).toBeLessThan(interactive.indexOf('user-startup'))
      expect(run(['-c', 'echo script'])).toBe('script\n')
    }
  )

  it.skipIf(!existsSync('/bin/zsh'))(
    "zsh keeps integrating when the user's .zshenv moves ZDOTDIR, and runs all their files there",
    () => {
      const home = mkdtempSync(join(tmpdir(), 'sim-shell-home-'))
      const userDir = join(home, '.config', 'zsh')
      mkdirSync(userDir, { recursive: true })
      writeFileSync(join(home, '.zshenv'), 'export ZDOTDIR="$HOME/.config/zsh"\n')
      writeFileSync(join(userDir, '.zprofile'), 'USER_PROFILE_RAN=1\n')
      writeFileSync(join(userDir, 'plugins.zsh'), 'USER_PLUGIN_RAN=1\n')
      writeFileSync(join(userDir, '.zshrc'), 'USER_RC_RAN=1\nsource "$ZDOTDIR/plugins.zsh"\n')
      writeFileSync(join(userDir, '.zlogin'), 'echo "login=$USER_RC_RAN"\n')
      const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home }
      const launch = buildShellLaunch('zsh', mkdtempSync(join(tmpdir(), 'sim-zsh-')), NONCE, env)

      const output = spawnSync(
        '/bin/zsh',
        [
          ...launch.args,
          '-i',
          '-c',
          'echo "profile=$USER_PROFILE_RAN rc=$USER_RC_RAN plugin=$USER_PLUGIN_RAN zdotdir=$ZDOTDIR"; whence -w __sim_precmd',
        ],
        { env: { ...env, ...launch.env }, encoding: 'utf8' }
      ).stdout

      expect(output).toContain(`profile=1 rc=1 plugin=1 zdotdir=${userDir}`)
      expect(output).toContain('__sim_precmd: function')
      expect(output).toContain('login=1')
    }
  )

  it.skipIf(!BASH_KEEPS_HOME)("bash sends it before the user's files", () => {
    const home = userHome('.bashrc')
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home }
    const launch = buildShellLaunch('bash', mkdtempSync(join(tmpdir(), 'sim-bash-')), NONCE, env)
    const output = spawnSync('/bin/bash', launch.args, {
      env: { ...env, ...launch.env },
      input: 'exit\n',
      encoding: 'utf8',
    }).stdout

    expect(output.indexOf(STARTUP)).toBeGreaterThanOrEqual(0)
    expect(output.indexOf(STARTUP)).toBeLessThan(output.indexOf('user-startup'))
  })
})

/**
 * The generated bash rc against a real bash, with a temp home standing in for the user's files.
 * Lines are fed on stdin to an interactive shell, which runs PROMPT_COMMAND and the DEBUG trap the
 * way it does at a terminal.
 */
describe.skipIf(!existsSync('/bin/bash'))('bash integration', () => {
  function runBash(
    files: Record<string, string>,
    input: string,
    // Linux's startup reads no /etc/profile, which on some CI images moves HOME off the temp home.
    platform: NodeJS.Platform = 'linux'
  ) {
    const home = mkdtempSync(join(tmpdir(), 'sim-shell-home-'))
    for (const [name, content] of Object.entries(files)) writeFileSync(join(home, name), content)
    const env = { PATH: '/usr/bin:/bin', HOME: home }
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: platform })
    let launch: ReturnType<typeof buildShellLaunch>
    try {
      launch = buildShellLaunch('bash', mkdtempSync(join(tmpdir(), 'sim-bash-')), NONCE, env)
    } finally {
      if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
    }
    const stdout = spawnSync('/bin/bash', launch.args, {
      env: { ...env, ...launch.env },
      input: `${input}exit\n`,
      encoding: 'utf8',
    }).stdout
    const { text, markers } = new ShellIntegrationParser(NONCE).parse(stdout)
    return { text, markers }
  }

  const commandLines = (markers: ShellMarker[]) =>
    markers.flatMap((marker) => (marker.kind === 'command-line' ? [marker.command] : []))

  it("reports only the user's commands when their PROMPT_COMMAND runs hooks at the prompt", () => {
    const { markers } = runBash(
      {
        '.bashrc': '__user_hook() { __hook_ran=1; }\nPROMPT_COMMAND="__user_hook;"\n',
      },
      'echo one\n\necho two\n'
    )

    expect(commandLines(markers)).toEqual(['echo one', 'echo two', 'exit'])
    expect(markers.filter((marker) => marker.kind === 'output-end')).toHaveLength(2)
  })

  it("keeps the user's own DEBUG trap running", () => {
    const { text, markers } = runBash(
      { '.bashrc': "trap '__user_trap=$BASH_COMMAND' DEBUG\n" },
      'echo "trap=$__user_trap"\n'
    )

    expect(text).toContain('trap=echo "trap=$__user_trap"')
    expect(commandLines(markers)).toEqual(['echo "trap=$__user_trap"', 'exit'])
  })

  it("keeps the last command's status for the next line", () => {
    const { text } = runBash(
      { '.bashrc': '__user_hook() { :; }\nPROMPT_COMMAND=__user_hook\n' },
      'false\necho "status=$?"\n'
    )

    expect(text).toContain('status=1')
  })

  const loginAndRcFiles = {
    '.bash_profile': 'export FROM_PROFILE=1\n[ -f ~/.bashrc ] && . ~/.bashrc\n',
    '.bashrc': 'RC_RUNS=$((RC_RUNS + 1))\n',
  }

  it.skipIf(!BASH_KEEPS_HOME)(
    "runs the login files a macOS terminal's bash would, reading .bashrc once",
    () => {
      const { text } = runBash(
        loginAndRcFiles,
        'echo "profile=$FROM_PROFILE rc=$RC_RUNS path=$PATH"\n',
        'darwin'
      )

      expect(text).toContain('profile=1 rc=1')
      // /etc/profile's path_helper puts the system paths on PATH, as it does in Terminal.
      if (existsSync('/usr/libexec/path_helper')) expect(text).toMatch(/path=.*\/usr\/sbin/)
    }
  )

  it.skipIf(!BASH_KEEPS_HOME)(
    'still reads .bashrc on macOS when the user has no login files',
    () => {
      const { text } = runBash(
        { '.bashrc': 'RC_RUNS=$((RC_RUNS + 1))\n' },
        'echo "rc=$RC_RUNS"\n',
        'darwin'
      )

      expect(text).toContain('rc=1')
    }
  )

  it('reads only .bashrc on Linux, whose terminals start non-login shells', () => {
    const { text } = runBash(loginAndRcFiles, 'echo "profile=$FROM_PROFILE rc=$RC_RUNS"\n', 'linux')

    expect(text).toContain('profile= rc=1')
  })
})

describe.skipIf(process.platform !== 'darwin')('the locale the shell starts with on macOS', () => {
  const charCount = (env: Record<string, string>) =>
    spawnSync('/bin/sh', ['-c', "printf 'é' | wc -m"], { env, encoding: 'utf8' }).stdout.trim()

  it('is UTF-8 when the app was opened without one, as from Finder', () => {
    const env = { PATH: '/usr/bin:/bin' }

    expect(charCount({ ...env, ...localeEnv(env, 'en-US') })).toBe('1')
  })

  it("falls back to a locale the system has when the app's language has no match", () => {
    const env = { PATH: '/usr/bin:/bin' }

    expect(charCount({ ...env, ...localeEnv(env, 'xx-QQ') })).toBe('1')
  })

  it('leaves a locale the user already set alone', () => {
    expect(localeEnv({ LC_ALL: 'C' }, 'en-US')).toEqual({})
    expect(localeEnv({ LANG: 'fr_FR.UTF-8' }, 'en-US')).toEqual({})
  })
})
