/**
 * Shell integration: the mechanism that turns an opaque byte stream into
 * structured commands.
 *
 * Writing `npm test\r` into a PTY tells you nothing about where that command's
 * output begins, when it ends, or what it exited with. The fix, pioneered by
 * FinalTerm and standardised in practice by VS Code, is to have the shell
 * itself announce those boundaries with OSC escape sequences emitted from its
 * prompt hooks. We speak VS Code's `OSC 633` grammar because it is the
 * best-tested variant and its semantics are documented.
 *
 * Every sequence carries a per-session nonce. This is a security requirement,
 * not decoration: the terminal renders untrusted bytes, so `cat` of a file
 * containing a literal `\e]633;D;0\a` would otherwise let arbitrary file
 * content forge "the command finished successfully" and feed the agent a
 * fabricated exit code. Markers whose nonce does not match are ignored.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { programName } from '@sim/terminal-protocol'

const SUPPORTED_SHELLS = ['zsh', 'bash', 'pwsh', 'powershell'] as const

/** Shells we can install prompt hooks into. */
export type SupportedShell = (typeof SUPPORTED_SHELLS)[number]

/**
 * A shell's program name, as it is reported to the agent: no directory (either
 * separator), no login dash, no `.exe`. `C:\Windows\...\PowerShell.exe` is
 * `powershell`, `-zsh` is `zsh`.
 */
export function shellKind(shellPath: string): string {
  return programName(shellPath).replace(/^-/, '').toLowerCase()
}

export function detectShell(shellPath: string): SupportedShell | null {
  const kind = shellKind(shellPath)
  return SUPPORTED_SHELLS.find((shell) => shell === kind) ?? null
}

export function createNonce(): string {
  return randomBytes(16).toString('hex')
}

/**
 * Marker kinds we act on. `A` (prompt start) doubles as the "integration is
 * live" signal; `B` (prompt end) says the prompt is drawn and reading input;
 * `C`/`D` bracket a command's output; `E` reports the exact
 * command line; `P` tracks the working directory across `cd`. `SimStartup` is
 * ours, not VS Code's: the shell sends it before running the user's startup
 * files, so a shell that is still starting can be told from one we never
 * instrumented.
 */
export type ShellMarker =
  | { kind: 'startup' }
  | { kind: 'prompt-start' }
  | { kind: 'prompt-end' }
  | { kind: 'command-line'; command: string }
  | { kind: 'output-start' }
  | { kind: 'output-end'; exitCode: number }
  | { kind: 'cwd'; cwd: string }

export interface ParseResult {
  /** Stream with the OSC 633 sequences removed, safe to hand to xterm.js. */
  text: string
  markers: ShellMarker[]
  /**
   * Where each marker fell in `text`: `markers[i]` came after `text.slice(0, offsets[i])`. A fast
   * command's start, output and end can share one chunk, so output belongs to a command only
   * between its own markers.
   */
  offsets: number[]
}

/**
 * Undoes the escaping applied by the shell hooks: `\\` is one backslash and
 * `\xHH` one character. Both are read in one pass, so `C:\x3b`, which the
 * hooks send as `C:\\x3b`, comes back unchanged rather than as `C:\;`.
 */
function unescapeValue(value: string): string {
  return value.replace(/\\(?:\\|x([0-9a-fA-F]{2}))/g, (_match, hex: string | undefined) =>
    hex === undefined ? '\\' : String.fromCharCode(Number.parseInt(hex, 16))
  )
}

/**
 * Incremental parser. PTY chunks split escape sequences at arbitrary byte
 * offsets, so a partial trailing sequence is held back until the rest arrives
 * rather than being emitted as garbage or mis-parsed.
 */
export class ShellIntegrationParser {
  private pending = ''

  constructor(private readonly nonce: string) {}

  /**
   * Cap on a held-back partial sequence. A stream containing a bare `\e]` that
   * never terminates would otherwise grow `pending` without bound; past this
   * length we accept that it was not a marker and release it.
   */
  private static readonly MAX_PENDING = 8192

  parse(chunk: string): ParseResult {
    const buffer = this.pending + chunk
    this.pending = ''

    const markers: ShellMarker[] = []
    const offsets: number[] = []
    let text = ''
    let index = 0

    while (index < buffer.length) {
      const start = buffer.indexOf('\u001b]633;', index)
      if (start === -1) {
        text += buffer.slice(index)
        break
      }
      text += buffer.slice(index, start)

      const terminator = findTerminator(buffer, start)
      if (terminator === null) {
        // Incomplete sequence: hold it for the next chunk unless it has grown
        // implausibly long, in which case treat it as ordinary text.
        const tail = buffer.slice(start)
        if (tail.length > ShellIntegrationParser.MAX_PENDING) {
          text += tail
        } else {
          this.pending = tail
        }
        break
      }

      const body = buffer.slice(start + '\u001b]633;'.length, terminator.index)
      const marker = this.toMarker(body)
      if (marker) {
        markers.push(marker)
        offsets.push(text.length)
      }
      index = terminator.index + terminator.length
    }

    return { text, markers, offsets }
  }

  private toMarker(body: string): ShellMarker | null {
    const parts = body.split(';')
    const kind = parts[0]

    // The nonce is always last. Without a match the sequence did not come from
    // our prompt hooks, so it is untrusted output that must not be acted on.
    const nonce = parts[parts.length - 1]
    if (nonce !== this.nonce) return null

    switch (kind) {
      case 'SimStartup':
        return { kind: 'startup' }
      case 'A':
        return { kind: 'prompt-start' }
      case 'B':
        return { kind: 'prompt-end' }
      case 'C':
        return { kind: 'output-start' }
      case 'D': {
        const exitCode = Number.parseInt(parts[1] ?? '', 10)
        return { kind: 'output-end', exitCode: Number.isFinite(exitCode) ? exitCode : 0 }
      }
      case 'E':
        return { kind: 'command-line', command: unescapeValue(parts.slice(1, -1).join(';')) }
      case 'P': {
        const value = parts.slice(1, -1).join(';')
        if (!value.startsWith('Cwd=')) return null
        return { kind: 'cwd', cwd: unescapeValue(value.slice('Cwd='.length)) }
      }
      default:
        return null
    }
  }
}

/** OSC sequences end with BEL or ST; both appear in the wild. */
function findTerminator(buffer: string, from: number): { index: number; length: number } | null {
  const bel = buffer.indexOf('\u0007', from)
  const st = buffer.indexOf('\u001b\\', from)
  if (bel !== -1 && (st === -1 || bel < st)) return { index: bel, length: 1 }
  if (st !== -1) return { index: st, length: 2 }
  return null
}

/**
 * zsh reads all of its startup files from `ZDOTDIR`, so pointing that at a
 * generated directory is the only hook that works for login *and* interactive
 * shells. Each generated file sources the user's real one first, so their
 * prompt, aliases, and PATH win over ours.
 */
function writeZshFiles(dir: string, nonce: string, originalZdotdir: string): void {
  // The user's file runs with ZDOTDIR at their own directory, so it finds its siblings and
  // plugins there. A file that moves ZDOTDIR (an XDG `.zshenv`) moves where the rest of theirs are
  // read from; ZDOTDIR then points back here, so zsh reads our next file.
  const sourceOriginal = (file: string) => `if [ -f "$SIM_ZDOTDIR_ORIG/${file}" ]; then
  __sim_zdotdir="$ZDOTDIR"
  ZDOTDIR="$SIM_ZDOTDIR_ORIG"
  builtin source "$SIM_ZDOTDIR_ORIG/${file}"
  SIM_ZDOTDIR_ORIG="\${ZDOTDIR:-$HOME}"
  ZDOTDIR="$__sim_zdotdir"
  builtin unset __sim_zdotdir
fi`

  // `.zshenv` is the first file zsh reads, so the startup marker goes out before any of the user's
  // files run. Only from an interactive shell: a script's output must not carry it.
  writeFileSync(
    join(dir, '.zshenv'),
    `[[ -o interactive ]] && builtin printf '\\e]633;SimStartup;%s\\a' '${nonce}'
SIM_ZDOTDIR_ORIG="\${SIM_ZDOTDIR_ORIG:-${originalZdotdir}}"
${sourceOriginal('.zshenv')}
`
  )
  writeFileSync(join(dir, '.zprofile'), `${sourceOriginal('.zprofile')}\n`)
  writeFileSync(join(dir, '.zlogin'), `${sourceOriginal('.zlogin')}\n`)

  writeFileSync(
    join(dir, '.zshrc'),
    `${sourceOriginal('.zshrc')}

# Restore ZDOTDIR so anything the user's config spawns behaves normally.
ZDOTDIR="$SIM_ZDOTDIR_ORIG"

__sim_nonce='${nonce}'
__sim_in_cmd=''

__sim_esc() {
  local s=\${1//\\\\/\\\\\\\\}
  s=\${s//;/\\\\x3b}
  s=\${s//$'\\n'/\\\\x0a}
  builtin printf '%s' "$s"
}

__sim_preexec() {
  __sim_in_cmd=1
  builtin printf '\\e]633;E;%s;%s\\a' "$(__sim_esc "$1")" "$__sim_nonce"
  builtin printf '\\e]633;C;%s\\a' "$__sim_nonce"
}

__sim_precmd() {
  local st=$?
  # Cwd is reported before the finish marker so a \`cd\` is already visible by
  # the time the command's result is resolved.
  builtin printf '\\e]633;P;Cwd=%s;%s\\a' "$(__sim_esc "$PWD")" "$__sim_nonce"
  if [ -n "$__sim_in_cmd" ]; then
    builtin printf '\\e]633;D;%s;%s\\a' "$st" "$__sim_nonce"
  fi
  __sim_in_cmd=''
  builtin printf '\\e]633;A;%s\\a' "$__sim_nonce"
}

# zsh appends this marker when output does not end in a newline. It is display
# noise that would otherwise be captured as part of a command's output.
PROMPT_EOL_MARK=''

autoload -Uz add-zsh-hook
add-zsh-hook preexec __sim_preexec
add-zsh-hook precmd __sim_precmd
`
  )
}

/**
 * The startup files bash reads as a macOS terminal's login shell: /etc/profile puts the system
 * paths on PATH, and ~/.bash_profile (which conventionally sources ~/.bashrc) is where Homebrew,
 * nvm and PATH changes usually live. ~/.bashrc is read directly only when there is no login file.
 */
const MACOS_BASH_STARTUP = `[ -r /etc/profile ] && builtin source /etc/profile
if [ -r "$HOME/.bash_profile" ]; then builtin source "$HOME/.bash_profile"
elif [ -r "$HOME/.bash_login" ]; then builtin source "$HOME/.bash_login"
elif [ -r "$HOME/.profile" ]; then builtin source "$HOME/.profile"
elif [ -r "$HOME/.bashrc" ]; then builtin source "$HOME/.bashrc"
fi`

/** Terminals elsewhere, like Linux's, start non-login shells, which read only ~/.bashrc. */
const NON_LOGIN_BASH_STARTUP = '[ -f "$HOME/.bashrc" ] && builtin source "$HOME/.bashrc"'

/**
 * bash has no preexec hook, so command start is detected with a DEBUG trap and command end from
 * PROMPT_COMMAND, the way bash-preexec does it (and through bash-preexec itself when the user loads
 * it). The trap also fires for every hook the user's PROMPT_COMMAND runs at the prompt, so it only
 * reports a command once `__sim_prompt`, run last, has armed it; the first command disarms it,
 * which also keeps the rest of a pipeline from reporting. `__sim_prompt` also ends PS1 with the
 * prompt-end marker, after the user's hooks have had their chance to rebuild PS1.
 */
function writeBashFile(dir: string, nonce: string): string {
  const rcPath = join(dir, 'sim-bash-rc.sh')
  writeFileSync(
    rcPath,
    `builtin printf '\\e]633;SimStartup;%s\\a' '${nonce}'
# MSYS and Cygwin (Git Bash) set up PATH, /usr/bin included, in /etc/profile, which only a login
# shell reads; their cwd is a POSIX path (/c/..., /tmp) that only cygpath can map to Windows.
# Starting a process is slow there, so cygpath runs only when the directory changed.
if [ -x /usr/bin/cygpath ]; then
  [ -f /etc/profile ] && builtin source /etc/profile
  __sim_cwd_of=''
  __sim_cwd() {
    [ "$PWD" = "$__sim_cwd_of" ] && return
    __sim_cwd_of=$PWD
    __sim_cwd_value=$(/usr/bin/cygpath -w "$PWD" 2>/dev/null) || __sim_cwd_value=$PWD
  }
else
  __sim_cwd() { __sim_cwd_value=$PWD; }
fi

${process.platform === 'darwin' ? MACOS_BASH_STARTUP : NON_LOGIN_BASH_STARTUP}

__sim_nonce='${nonce}'
__sim_in_cmd=''
__sim_armed=''

# Sets __sim_escaped rather than printing it, so no subshell is forked to read it.
__sim_esc() {
  __sim_escaped=\${1//\\\\/\\\\\\\\}
  __sim_escaped=\${__sim_escaped//;/\\\\x3b}
  __sim_escaped=\${__sim_escaped//$'\\n'/\\\\x0a}
}

__sim_preexec() {
  __sim_in_cmd=1
  __sim_esc "$1"
  builtin printf '\\e]633;E;%s;%s\\a' "$__sim_escaped" "$__sim_nonce"
  builtin printf '\\e]633;C;%s\\a' "$__sim_nonce"
}

__sim_precmd() {
  local st=$?
  # Cwd is reported before the finish marker so a \`cd\` is already visible by
  # the time the command's result is resolved.
  __sim_cwd
  __sim_esc "$__sim_cwd_value"
  builtin printf '\\e]633;P;Cwd=%s;%s\\a' "$__sim_escaped" "$__sim_nonce"
  if [ -n "$__sim_in_cmd" ]; then
    builtin printf '\\e]633;D;%s;%s\\a' "$st" "$__sim_nonce"
  fi
  __sim_in_cmd=''
  return $st
}

# The prompt-end marker rides at the end of PS1, so readline itself draws it once the prompt is up
# and reading.
__sim_prompt() {
  local marker="\\[\\e]633;B;\${__sim_nonce}\\a\\]"
  case "$PS1" in *"$marker") ;; *) PS1="$PS1$marker" ;; esac
  builtin printf '\\e]633;A;%s\\a' "$__sim_nonce"
  __sim_armed=1
}

if [ -n "\${bash_preexec_imported:-}\${__bp_imported:-}" ]; then
  __sim_bp_precmd() {
    __sim_precmd
    __sim_prompt
  }
  preexec_functions+=(__sim_preexec)
  precmd_functions+=(__sim_bp_precmd)
else
  # Takes and ends on the previous command's last argument, so \`$_\` survives the trap. Every path
  # ends in \`:\`, whose status is 0: under \`extdebug\` a non-zero status would skip the command.
  __sim_debug() {
    if [ -z "$__sim_armed" ] || [ -n "\${COMP_LINE:-}" ]; then
      :
    else
      __sim_armed=''
      case "$BASH_COMMAND" in
        __sim_*) ;;
        *) __sim_preexec "$BASH_COMMAND" ;;
      esac
    fi
    : "$1"
  }

  # A DEBUG trap the user's files set keeps running, after ours.
  __sim_prior_debug=$(builtin trap -p DEBUG)
  __sim_prior_debug=\${__sim_prior_debug#trap -- }
  __sim_prior_debug=\${__sim_prior_debug% DEBUG}
  builtin eval "__sim_prior_debug=\${__sim_prior_debug:-''}"
  builtin trap "__sim_debug \\"\\$_\\"\${__sim_prior_debug:+$'\\n'\$__sim_prior_debug}" DEBUG
  builtin unset __sim_prior_debug

  # bash 5.1 runs every element of an array PROMPT_COMMAND; earlier versions only a string.
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
    PROMPT_COMMAND=(__sim_precmd "\${PROMPT_COMMAND[@]}" __sim_prompt)
  else
    PROMPT_COMMAND="__sim_precmd"$'\\n'"\${PROMPT_COMMAND:-}"$'\\n'"__sim_prompt"
  fi
fi
`
  )
  return rcPath
}

/**
 * PowerShell (7 and Windows PowerShell 5.1) has no preexec hook either. The
 * command line is caught by wrapping PSReadLine's `PSConsoleHostReadLine`,
 * which returns each line the user accepts, and the finish by wrapping
 * `prompt`. Without PSReadLine there is no line to report, so nothing is
 * installed and the agent is refused as for any uninstrumented shell.
 *
 * The shell starts with `-NoProfile` and this script loads the profiles
 * itself, in PowerShell's own order, so the startup marker goes out before any
 * of the user's code runs and the hooks wrap the prompt their profile set
 * (oh-my-posh, starship) rather than being replaced by it. The script travels
 * as `-EncodedCommand` because a `.ps1` file is refused under Windows
 * PowerShell's default `Restricted` execution policy; the profiles stay under
 * the user's policy exactly as they would without us.
 *
 * The exit code is 0 when the line succeeded, else `$LASTEXITCODE` when a
 * native program the line ran set a failing one, else 1 (a failing cmdlet has
 * no code). `$LASTEXITCODE` outlives the line that set it, so it counts as this
 * line's only when it changed, or when it is unchanged and the line added no
 * error record (a native program failing with the same code again); a failing
 * cmdlet after a failing program is 1, not that program's code. Both are only
 * read, so the user's own `$LASTEXITCODE` and `$Error` are left as they were.
 */
function powerShellScript(nonce: string): string {
  return String.raw`$Global:__SimNonce = '${nonce}'
$Global:__SimInCommand = $false

function Global:__Sim-Osc([string]$Body) {
  "$([char]27)]633;$Body;$Global:__SimNonce$([char]7)"
}

function Global:__Sim-Escape([string]$Value) {
  [regex]::Replace($Value, '[\\;\x00-\x1f]', {
    param($m)
    if ($m.Value -eq '\') { '\\' } else { '\x{0:x2}' -f [int][char]$m.Value }
  })
}

[Console]::Write((__Sim-Osc 'SimStartup'))

foreach ($__simProfile in @($PROFILE.AllUsersAllHosts, $PROFILE.AllUsersCurrentHost, $PROFILE.CurrentUserAllHosts, $PROFILE.CurrentUserCurrentHost)) {
  if ($__simProfile -and (Test-Path -LiteralPath $__simProfile -PathType Leaf)) {
    try { . $__simProfile } catch { Write-Error -ErrorRecord $_ }
  }
}
Remove-Variable -Name __simProfile -ErrorAction SilentlyContinue

if (-not (Get-Module -Name PSReadLine)) { Import-Module PSReadLine -ErrorAction SilentlyContinue }

if (Test-Path -Path Function:\PSConsoleHostReadLine) {
  # Sim clears a half-typed line with Ctrl+U before typing a command; Windows mode leaves it unbound.
  try {
    if (-not (Get-PSReadLineKeyHandler -Bound | Where-Object { $_.Key -eq 'Ctrl+u' })) {
      Set-PSReadLineKeyHandler -Chord 'Ctrl+u' -Function BackwardDeleteLine
    }
  } catch {}

  $Global:__SimReadLine = $function:PSConsoleHostReadLine
  function Global:PSConsoleHostReadLine {
    $line = & $Global:__SimReadLine
    if (-not [string]::IsNullOrWhiteSpace($line)) {
      $Global:__SimInCommand = $true
      $Global:__SimLastExitCode = $global:LASTEXITCODE
      $Global:__SimLastError = if ($global:Error.Count -gt 0) { $global:Error[0] } else { $null }
      [Console]::Write((__Sim-Osc "E;$(__Sim-Escape $line)") + (__Sim-Osc 'C'))
    }
    $line
  }

  $Global:__SimPrompt = $function:prompt
  if (-not $Global:__SimPrompt) { $Global:__SimPrompt = { "PS $($PWD.Path)> " } }
  function Global:prompt {
    $succeeded = $global:?
    $nativeExitCode = $global:LASTEXITCODE
    # Cwd is reported before the finish marker so a cd is already visible by the time the
    # command's result is resolved.
    $markers = ''
    if ($PWD.Provider.Name -eq 'FileSystem') {
      $markers += (__Sim-Osc "P;Cwd=$(__Sim-Escape $PWD.ProviderPath)")
    }
    if ($Global:__SimInCommand) {
      $Global:__SimInCommand = $false
      $newError = $global:Error.Count -gt 0 -and -not [object]::ReferenceEquals($global:Error[0], $Global:__SimLastError)
      $nativeRan = $nativeExitCode -is [int] -and ($nativeExitCode -ne $Global:__SimLastExitCode -or -not $newError)
      $exitCode = if ($succeeded) { 0 } elseif ($nativeRan -and $nativeExitCode -ne 0) { $nativeExitCode } else { 1 }
      $markers += (__Sim-Osc "D;$exitCode")
    }
    $markers += (__Sim-Osc 'A')
    # Written before the user's prompt runs, so anything it writes itself (Write-Host,
    # [Console]::Write) lands after the finish marker instead of in the command's output.
    [Console]::Write($markers)
    # Hands the user's prompt the $? it would have seen, for prompts that show the last result.
    if (-not $succeeded) { Write-Error 'failure' -ErrorAction Ignore }
    $userPrompt = (& $Global:__SimPrompt) -join ''
    $userPrompt + (__Sim-Osc 'B')
  }
}
`
}

/** PowerShell's `-EncodedCommand` takes base64 of UTF-16LE text. */
function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/**
 * `LANG` for a shell on macOS whose environment sets no locale, as an app opened from Finder or the
 * Dock gets none: without one, programs run in the C locale and print `é` as `<00e9>` or `?`. Built
 * from the app's locale (`en-US` becomes `en_US.UTF-8`), falling back to `en_US.UTF-8` when the
 * system has no such locale. A locale the user set is left alone, as is every other platform, whose
 * desktop session passes one on.
 */
export function localeEnv(env: Record<string, string>, appLocale: string): Record<string, string> {
  if (process.platform !== 'darwin' || env.LANG || env.LC_ALL || env.LC_CTYPE) return {}
  const [language, ...rest] = appLocale.split(/[-_]/)
  const region = rest.reverse().find((part) => /^[A-Za-z]{2}$/.test(part))
  const candidate =
    language && region ? `${language.toLowerCase()}_${region.toUpperCase()}.UTF-8` : null
  return {
    LANG: candidate && existsSync(join('/usr/share/locale', candidate)) ? candidate : 'en_US.UTF-8',
  }
}

export interface ShellLaunch {
  args: string[]
  env: Record<string, string>
}

/**
 * Generates the startup files for `shell` inside `dir` and returns the
 * arguments and environment overrides needed to make it load them.
 */
export function buildShellLaunch(
  shell: SupportedShell,
  dir: string,
  nonce: string,
  env: Record<string, string>
): ShellLaunch {
  if (shell === 'pwsh' || shell === 'powershell') {
    return {
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NoExit',
        '-EncodedCommand',
        encodePowerShellCommand(powerShellScript(nonce)),
      ],
      env: {},
    }
  }

  mkdirSync(dir, { recursive: true })

  if (shell === 'zsh') {
    writeZshFiles(dir, nonce, env.ZDOTDIR || env.HOME || '')
    return {
      args: ['-l'],
      env: { ZDOTDIR: dir, SIM_ZDOTDIR_ORIG: env.ZDOTDIR || env.HOME || '' },
    }
  }

  const rcPath = writeBashFile(dir, nonce)
  // Git Bash reads `C:/...` without the MS-DOS path warning `C:\...` can raise.
  const initFile = sep === '\\' ? rcPath.replaceAll('\\', '/') : rcPath
  // `--init-file` is honoured only by interactive non-login bash, so the login
  // flag is deliberately omitted here; the generated file reads the login files itself.
  return { args: ['--init-file', initFile, '-i'], env: {} }
}
