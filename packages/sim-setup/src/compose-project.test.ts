import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { composeFileSet, standaloneComposeProjectName } from './compose-project'

describe('standaloneComposeProjectName', () => {
  it('isolates installations that share the same directory basename', () => {
    expect(standaloneComposeProjectName('/srv/one/sim')).not.toBe(
      standaloneComposeProjectName('/srv/two/sim')
    )
  })
})

describe('composeFileSet', () => {
  let dir: string
  let base: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sim-setup-files-'))
    base = path.join(dir, 'docker-compose.prod.yml')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps the files Compose recorded for the running project over .env and overrides', () => {
    writeFileSync(base, '')
    const overlay = path.join(dir, 'docker-compose.ollama.yml')
    writeFileSync(overlay, '')
    writeFileSync(path.join(dir, '.env'), 'COMPOSE_FILE=other.yml\n')
    writeFileSync(path.join(dir, 'docker-compose.override.yml'), '')

    expect(composeFileSet({ baseFile: base, dir, recordedFiles: [base, overlay] })).toEqual({
      files: [base, overlay],
      warnings: [],
    })
  })

  it('leaves out a recorded overlay that no longer exists and says so', () => {
    writeFileSync(base, '')
    const gone = path.join(dir, 'docker-compose.ollama.yml')

    const { files, warnings } = composeFileSet({
      baseFile: base,
      dir,
      recordedFiles: [base, gone],
    })

    expect(files).toEqual([base])
    expect(warnings).toEqual([expect.stringContaining(gone)])
  })

  it('reads COMPOSE_FILE from the install .env with its path separator', () => {
    writeFileSync(base, '')
    mkdirSync(path.join(dir, 'overlays'))
    writeFileSync(path.join(dir, 'overlays/cron.yml'), '')
    writeFileSync(
      path.join(dir, '.env'),
      'COMPOSE_PATH_SEPARATOR=;\nCOMPOSE_FILE=docker-compose.prod.yml;overlays/cron.yml\n'
    )

    expect(composeFileSet({ baseFile: base, dir }).files).toEqual([
      base,
      path.join(dir, 'overlays/cron.yml'),
    ])
  })

  it('splits COMPOSE_FILE on the OS path-list separator by default, as Compose does', () => {
    const posixDelimiter = path.delimiter
    Object.assign(path, { delimiter: ';' })
    try {
      writeFileSync(base, '')
      writeFileSync(path.join(dir, 'cron.yml'), '')
      writeFileSync(path.join(dir, '.env'), 'COMPOSE_FILE=docker-compose.prod.yml;cron.yml\n')

      expect(composeFileSet({ baseFile: base, dir }).files).toEqual([
        base,
        path.join(dir, 'cron.yml'),
      ])
    } finally {
      Object.assign(path, { delimiter: posixDelimiter })
    }
  })

  it('leaves out a COMPOSE_FILE entry that no longer exists and says so', () => {
    writeFileSync(base, '')
    writeFileSync(path.join(dir, '.env'), 'COMPOSE_FILE=docker-compose.prod.yml:gone.yml\n')

    const { files, warnings } = composeFileSet({ baseFile: base, dir })

    expect(files).toEqual([base])
    expect(warnings).toEqual([expect.stringContaining(path.join(dir, 'gone.yml'))])
  })

  it('ignores a COMPOSE_FILE that does not include the base file', () => {
    writeFileSync(path.join(dir, 'docker-compose.local.yml'), '')
    writeFileSync(path.join(dir, 'docker-compose.ollama.yml'), '')
    writeFileSync(
      path.join(dir, '.env'),
      'COMPOSE_FILE=docker-compose.local.yml:docker-compose.ollama.yml\n'
    )

    const { files, warnings } = composeFileSet({ baseFile: base, dir })

    expect(files).toEqual([base])
    expect(warnings).toEqual([
      expect.stringContaining('does not include an existing docker-compose.prod.yml'),
    ])
  })

  it('adds docker-compose.override.yml only when it exists', () => {
    expect(composeFileSet({ baseFile: base, dir }).files).toEqual([base])

    const override = path.join(dir, 'docker-compose.override.yml')
    writeFileSync(override, '')
    expect(composeFileSet({ baseFile: base, dir }).files).toEqual([base, override])
  })
})
