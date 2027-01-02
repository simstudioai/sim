import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  canonicalOrigin,
  createConfigStore,
  DEFAULT_ORIGIN,
  isSafeInternalPath,
  isSimCloudOrigin,
  partitionForOrigin,
  validateOriginInput,
} from '@/main/config'

function tempSettingsPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'sim-desktop-config-')), 'settings.json')
}

describe('validateOriginInput', () => {
  it('accepts http only for loopback hosts', () => {
    expect(validateOriginInput('http://localhost:3000')).toEqual({
      ok: true,
      origin: 'http://localhost:3000',
    })
    expect(validateOriginInput('http://127.0.0.1:3000').ok).toBe(true)
    expect(validateOriginInput('http://evil.example').ok).toBe(false)
  })

  it('rejects credentials, bad schemes, and garbage', () => {
    expect(validateOriginInput('https://user:pass@sim.ai').ok).toBe(false)
    expect(validateOriginInput('ftp://sim.ai').ok).toBe(false)
    expect(validateOriginInput('sim.ai').ok).toBe(false)
    expect(validateOriginInput('').ok).toBe(false)
  })
})

describe('partitionForOrigin', () => {
  it('gives every other origin an isolated persistent partition', () => {
    const partition = partitionForOrigin('https://self-hosted.example:8443')
    expect(partition).toMatch(/^persist:sim-/)
    expect(partition).not.toBe(partitionForOrigin('https://other.example'))
  })
})

describe('canonicalOrigin', () => {
  it('keeps a rewritten install on its existing cookie partition', () => {
    // The whole point of rewriting rather than leaving the apex in place: the
    // apex no longer equals DEFAULT_ORIGIN, so an un-rewritten install would
    // be moved to a fresh empty jar and silently signed out on update.
    expect(partitionForOrigin(canonicalOrigin('https://sim.ai'))).toBe('persist:sim')
    expect(partitionForOrigin('https://sim.ai')).not.toBe('persist:sim')
  })
})

describe('isSafeInternalPath', () => {
  it('rejects protocol-relative, backslash, absolute, and oversized values', () => {
    expect(isSafeInternalPath('//evil.example')).toBe(false)
    expect(isSafeInternalPath('/a\\evil')).toBe(false)
    expect(isSafeInternalPath('https://evil.example/x')).toBe(false)
    expect(isSafeInternalPath('workspace')).toBe(false)
    expect(isSafeInternalPath('')).toBe(false)
    expect(isSafeInternalPath(`/${'a'.repeat(2100)}`)).toBe(false)
    expect(isSafeInternalPath(42)).toBe(false)
  })
})

describe('createConfigStore', () => {
  it('does not carry settings across an invalid stored origin or retain them after repair', () => {
    const filePath = tempSettingsPath()
    const original = JSON.stringify({
      origin: 'http://evil.example',
      browserKnownSites: [{ hostname: 'private.example', lastVisitedAt: '2026-01-01' }],
      browserDownloadDirectory: '/private/downloads',
    })
    writeFileSync(filePath, original)
    const store = createConfigStore(filePath, {})

    expect(store.isPersistenceAvailable()).toBe(false)
    expect(store.getOrigin()).toBe(DEFAULT_ORIGIN)
    expect(store.get('browserKnownSites')).toBeUndefined()
    expect(store.get('browserDownloadDirectory')).toBeUndefined()
    store.set('zoomLevel', 2)
    store.flush()
    expect(readFileSync(filePath, 'utf8')).toBe(original)

    expect(store.setOrigin('https://self-hosted.example').ok).toBe(true)
    const repaired = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(repaired.browserKnownSites).toBeUndefined()
    expect(repaired.browserDownloadDirectory).toBeUndefined()
    expect(readFileSync(filePath, 'utf8')).not.toContain('private.example')
  })

  it('names why a rejected file was not used and keeps a copy when repairing it', () => {
    for (const [contents, problem] of [
      ['{ "origin": "https://sim.example.com", }', 'unparseable'],
      ['[]', 'unparseable'],
      ['{ "origin": null }', 'unparseable'],
      ['{ "origin": "http://192.168.1.20:3000" }', 'invalid-origin'],
    ] as const) {
      const filePath = tempSettingsPath()
      writeFileSync(filePath, contents)
      const store = createConfigStore(filePath, {})
      expect(store.getLoadProblem()?.kind).toBe(problem)

      expect(store.setOrigin(DEFAULT_ORIGIN).ok).toBe(true)
      expect(store.getLoadProblem()).toBeNull()
      const backups = readdirSync(dirname(filePath)).filter((name) =>
        name.startsWith('settings.json.bak-')
      )
      expect(backups).toHaveLength(1)
      expect(readFileSync(join(dirname(filePath), backups[0]), 'utf8')).toBe(contents)
    }
  })

  it('reports no problem for a valid or missing file and keeps no copy when changing servers', () => {
    const filePath = tempSettingsPath()
    expect(createConfigStore(filePath, {}).getLoadProblem()).toBeNull()
    writeFileSync(filePath, JSON.stringify({ origin: 'https://sim.example.com' }))
    const store = createConfigStore(filePath, {})
    expect(store.getLoadProblem()).toBeNull()
    expect(store.setOrigin('https://other.example.com').ok).toBe(true)
    expect(readdirSync(dirname(filePath))).toEqual(['settings.json'])
  })

  it('drops the retired theme and zoom keys from disk on the next write', () => {
    const filePath = tempSettingsPath()
    writeFileSync(
      filePath,
      JSON.stringify({
        origin: DEFAULT_ORIGIN,
        browserTheme: 'dark',
        browserDefaultZoom: 125,
        terminalTheme: { kind: 'iterm', profileId: 'Solarized' },
        terminalDefaultZoom: 90,
      })
    )
    const store = createConfigStore(filePath, {})
    store.set('zoomLevel', 2)
    expect(store.flush()).toBe(true)

    const saved = JSON.parse(readFileSync(filePath, 'utf8'))
    for (const key of [
      'browserTheme',
      'browserDefaultZoom',
      'terminalTheme',
      'terminalDefaultZoom',
    ]) {
      expect(saved).not.toHaveProperty(key)
    }
    expect(saved.zoomLevel).toBe(2)
  })

  it('retries a failed write instead of dropping every later change', () => {
    const filePath = tempSettingsPath()
    const parent = dirname(filePath)
    const store = createConfigStore(filePath, {})
    rmSync(parent, { recursive: true })
    writeFileSync(parent, 'not a directory')

    try {
      store.set('zoomLevel', 2)
      expect(store.flush()).toBe(false)

      rmSync(parent)
      mkdirSync(parent)
      store.set('trayEnabled', false)
      expect(store.flush()).toBe(true)
      expect(JSON.parse(readFileSync(filePath, 'utf8'))).toMatchObject({
        zoomLevel: 2,
        trayEnabled: false,
      })
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('reports a re-confirmed origin as saved only once pending changes reach disk', () => {
    const filePath = tempSettingsPath()
    const parent = dirname(filePath)
    const store = createConfigStore(filePath, {})
    rmSync(parent, { recursive: true })
    writeFileSync(parent, 'not a directory')

    try {
      store.set('computerUseAllowedApps', [])
      expect(store.setOrigin(DEFAULT_ORIGIN).ok).toBe(false)

      rmSync(parent)
      mkdirSync(parent)
      expect(store.setOrigin(DEFAULT_ORIGIN).ok).toBe(true)
      expect(JSON.parse(readFileSync(filePath, 'utf8')).computerUseAllowedApps).toEqual([])
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('keeps the active origin unchanged when its immediate write fails', () => {
    const filePath = tempSettingsPath()
    const parent = dirname(filePath)
    const store = createConfigStore(filePath, {})
    rmSync(parent, { recursive: true })
    writeFileSync(parent, 'not a directory')

    try {
      expect(store.setOrigin('https://sim.example.com')).toEqual({
        ok: false,
        error: "Couldn't save the desktop settings file",
      })
      expect(store.getOrigin()).toBe(DEFAULT_ORIGIN)
      expect(store.isPersistenceAvailable()).toBe(false)

      rmSync(parent)
      mkdirSync(parent)
      expect(store.setOrigin('https://sim.example.com')).toEqual({
        ok: true,
        origin: 'https://sim.example.com',
      })
      expect(store.isPersistenceAvailable()).toBe(true)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
})

describe('isSimCloudOrigin', () => {
  it('recognizes Sim-operated origins and nothing else', () => {
    for (const origin of ['https://sim.ai', 'https://www.sim.ai', 'https://www.staging.sim.ai']) {
      expect(isSimCloudOrigin(origin)).toBe(true)
    }
    // A lookalike host must not pass — the suffix check is on the parsed
    // hostname, never a prefix or substring of the raw string.
    for (const origin of [
      'https://sim.example.com',
      'https://sim.ai.evil.example',
      'https://notsim.ai',
      'http://localhost:3000',
      'not a url',
    ]) {
      expect(isSimCloudOrigin(origin)).toBe(false)
    }
  })
})
