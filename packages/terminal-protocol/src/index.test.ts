import { describeRunningCommand } from '@sim/terminal-protocol'
import { describe, expect, it } from 'vitest'

describe('describeRunningCommand', () => {
  it('drops the cd/export preamble an agent-launched terminal carries', () => {
    const command =
      'cd /Users/someone/Desktop/sim && export PATH="/opt/homebrew/bin:$PATH" && claude "Fix this runtime error in this repo: file upload fails"'
    expect(describeRunningCommand(command)).toBe('claude')
  })

  it('ignores separators inside quotes', () => {
    expect(describeRunningCommand('claude "build && test; deploy | ship"')).toBe('claude')
    expect(describeRunningCommand("claude 'a && b'")).toBe('claude')
  })

  it('honors backslash escapes only where the shell does', () => {
    // Escaped quote keeps the double-quoted run open, so `&&` stays quoted.
    expect(describeRunningCommand('claude "say \\" && rm -rf /"')).toBe('claude')
    // A backslash is literal inside single quotes, so that run closes and the
    // following `&&` is a real separator.
    expect(describeRunningCommand("claude 'a\\' && jest")).toBe('jest')
  })

  it('skips environment assignments and wrapper words', () => {
    expect(describeRunningCommand('NODE_ENV=test bun test')).toBe('bun')
    expect(describeRunningCommand('sudo /usr/bin/docker compose up')).toBe('docker')
    expect(describeRunningCommand('env FOO=1 nohup python train.py')).toBe('python')
  })

  it('names a Windows program by its file name without the directory or .exe', () => {
    expect(describeRunningCommand('C:\\tools\\node.exe server.js', 'pwsh')).toBe('node')
    expect(describeRunningCommand('& "C:\\Git\\bin\\git.EXE" status', 'pwsh')).toBe('git')
  })

  it('splits commands only where the shell does', () => {
    expect(describeRunningCommand('echo hi; npm test', 'cmd')).toBe('echo')
    expect(describeRunningCommand('echo hi & npm test', 'cmd')).toBe('npm')
    expect(describeRunningCommand('echo hi; npm test', 'pwsh')).toBe('npm')
  })

  it('keeps an escaped space inside the program path', () => {
    expect(describeRunningCommand('/Applications/My\\ Tool/bin/x --flag')).toBe('x')
    expect(describeRunningCommand('& C:\\My` Tools\\node.exe x', 'pwsh')).toBe('node')
  })

  it('keeps a quoted program path with spaces whole', () => {
    expect(describeRunningCommand('& "C:\\Program Files\\Git\\bin\\git.exe" status', 'pwsh')).toBe(
      'git'
    )
    expect(describeRunningCommand("& 'C:\\Program Files\\nodejs\\node.exe' x", 'powershell')).toBe(
      'node'
    )
    expect(describeRunningCommand('"C:\\Program Files\\Git\\bin\\git.exe" status', 'cmd')).toBe(
      'git'
    )
    expect(describeRunningCommand("'/opt/my tools/bin/deploy' --prod")).toBe('deploy')
  })

  it('reads a backslash as a path separator in Windows shells, never an escape', () => {
    expect(describeRunningCommand('cd C:\\; npm test', 'powershell')).toBe('npm')
  })

  it("honors each Windows shell's own escape character", () => {
    expect(describeRunningCommand('echo ^& npm test', 'cmd')).toBe('echo')
    expect(describeRunningCommand('echo `; npm test', 'pwsh')).toBe('echo')
  })

  it('reads a single quote in cmd as an ordinary character', () => {
    expect(describeRunningCommand("echo 'a & npm test'", 'cmd')).toBe('npm')
  })
})
