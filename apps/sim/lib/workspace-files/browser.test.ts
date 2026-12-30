import { describe, expect, it } from 'vitest'
import {
  fileBrowserKinds,
  fileBrowserMimeType,
  fileBrowserTypeLabel,
} from '@/lib/workspace-files/browser'

describe('fileBrowserTypeLabel', () => {
  it('reads a stored type with parameters or mixed case as its bare media type', () => {
    expect(fileBrowserMimeType('Image/PNG; charset=binary', 'file.bin')).toBe('image/png')
    expect(fileBrowserTypeLabel(' Text/Markdown ; charset=utf-8', 'notes.txt')).toBe(
      fileBrowserTypeLabel('text/markdown', 'notes.txt')
    )
  })

  it.each([
    ['text/plain', 'route.ts', 'TS'],
    ['video/mp2t', 'route.ts', 'TS'],
    ['text/plain', 'Dockerfile', 'Dockerfile'],
    ['text/plain', 'notes.mdx', 'MDX'],
    ['image/png', 'shot.ts', 'Image'],
  ])('reads a %s %s as %s: a code extension outranks only a generic type', (type, name, label) => {
    expect(fileBrowserTypeLabel(type, name)).toBe(label)
  })

  it('falls back to the extension when the stored type is generic, however it is spelled', () => {
    expect(fileBrowserMimeType('Application/Octet-Stream; x=1', 'song.mp3')).toBe(
      fileBrowserMimeType('', 'song.mp3')
    )
  })
})

describe('fileBrowserKinds', () => {
  it('counts any audio/* or video/* type as Audio or Video, as its Type label does', () => {
    expect([...fileBrowserKinds('video/x-unlisted', 'clip.bin')]).toEqual(['video'])
    expect(fileBrowserTypeLabel('video/x-unlisted', 'clip.bin')).toBe('Video')
    expect([...fileBrowserKinds('Audio/X-Unlisted; rate=44100', 'song.bin')]).toEqual(['audio'])
  })
})

describe('table lookups by name', () => {
  it('never reads an Object.prototype member as a label or a MIME type', () => {
    expect(fileBrowserTypeLabel('constructor', 'noext')).toBe('constructor')
    expect(fileBrowserTypeLabel('toString', 'noext')).toBe('toString')
    expect(fileBrowserMimeType('', 'file.constructor')).toBe(fileBrowserMimeType('', 'file.zzz'))
    expect(fileBrowserTypeLabel('', 'file.__proto__')).toBe('__PROTO__')
  })
})
