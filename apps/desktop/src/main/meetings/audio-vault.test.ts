import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { AudioVault, MAX_AUDIO_BYTES } from '@/main/meetings/audio-vault'

const TARGET = { meetingId: 'meeting-1', capture: 1 }

let dir: string
let vault: AudioVault

beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'sim-meeting-audio-')), 'meeting-audio')
  vault = new AudioVault(dir)
})

const files = () => (existsSync(dir) ? readdirSync(dir) : [])

/** Ten packets of a track, heard from `meetingMs`. */
function hear(target = TARGET, track: 'me' | 'others' = 'me', meetingMs = 5_000): void {
  vault.span(target, { track, segment: 'a', segmentMs: 0, meetingMs })
  for (let i = 0; i < 10; i += 1) {
    vault.packet(target, {
      track,
      segment: 'a',
      data: new Uint8Array(80).fill(i),
      durationUs: 20_000,
    })
  }
}

async function readAll(target = TARGET, track: 'me' | 'others' = 'me'): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const part of vault.read(target, track)) parts.push(Buffer.from(part))
  return Buffer.concat(parts)
}

it('reads back exactly the Ogg file it was given, and says its size and length', async () => {
  hear()
  await vault.seal(TARGET)
  const ogg = await readAll()
  expect(ogg.subarray(0, 4).toString()).toBe('OggS')
  const sealed = vault.sealed(TARGET, 'me')
  expect(sealed?.bytes).toBe(ogg.length)
  // Ten 20 ms packets, less the 6.5 ms of priming the header says to skip.
  expect(sealed?.durationMs).toBe(194)
  expect(sealed?.timeline).toEqual([{ fileMs: 0, meetingMs: 5_000 }])
  expect(vault.tracksFor(TARGET)).toEqual([{ track: 'me', bytes: ogg.length }])
})

it('keeps nothing readable on disk', async () => {
  hear()
  await vault.seal(TARGET)
  const [name] = files()
  const onDisk = readFileSync(join(dir, name))
  expect(onDisk.includes(Buffer.from('OggS'))).toBe(false)
  expect(onDisk.includes(Buffer.from('OpusHead'))).toBe(false)
  // Windows keeps no POSIX modes; recording is for macOS, where they hold.
  if (process.platform !== 'win32') expect(statSync(join(dir, name)).mode & 0o077).toBe(0)
})

it('refuses a file that was changed on disk', async () => {
  hear()
  await vault.seal(TARGET)
  const path = join(dir, files()[0])
  const bytes = readFileSync(path)
  bytes[bytes.length - 20] ^= 0xff
  writeFileSync(path, bytes)
  await expect(readAll()).rejects.toThrow()
})

it('refuses a record that claims more than the file holds, before making room for it', async () => {
  hear()
  await vault.seal(TARGET)
  const path = join(dir, files()[0])
  const bytes = readFileSync(path)
  bytes.writeUInt32BE(0xffff_ffff, 0)
  writeFileSync(path, bytes)
  await expect(readAll()).rejects.toThrow('not as it was written')
})

it('cannot read what another run wrote, which deletes it at launch', async () => {
  hear()
  await vault.seal(TARGET)
  const later = new AudioVault(dir)
  await expect(later.read(TARGET, 'me').next()).rejects.toThrow()
  await writeFile(join(dir, 'left-by-a-crash.sealed'), 'x')
  await later.wipeAll()
  expect(files()).toEqual([])
})

it('keeps what it is writing now when told to wipe what earlier runs left', async () => {
  hear()
  await vault.wipeAll()
  await vault.seal(TARGET)
  expect((await readAll()).length).toBe(vault.sealed(TARGET, 'me')?.bytes)
})

it('gives up on a track that grows too long, quietly, and sends none of it', async () => {
  vault.span(TARGET, { track: 'others', segment: 'a', segmentMs: 0, meetingMs: 0 })
  const big = new Uint8Array(60_000)
  const packets = Math.ceil(MAX_AUDIO_BYTES / big.length) + 1
  for (let i = 0; i < packets; i += 1) {
    expect(() =>
      vault.packet(TARGET, { track: 'others', segment: 'a', data: big, durationUs: 20_000 })
    ).not.toThrow()
  }
  await vault.seal(TARGET)
  expect(vault.tracksFor(TARGET)).toEqual([])
  await vi.waitFor(() => expect(files()).toEqual([]))
})

it('takes nothing more once sealed, and nothing at all of a track given up on', async () => {
  hear(TARGET, 'me')
  hear(TARGET, 'others')
  vault.fail(TARGET, 'others', 'Encoder failed')
  hear(TARGET, 'others')
  await vault.seal(TARGET)
  const sealed = vault.sealed(TARGET, 'me')
  hear(TARGET, 'me')
  expect(vault.sealed(TARGET, 'me')).toEqual(sealed)
  expect(vault.tracksFor(TARGET).map(({ track }) => track)).toEqual(['me'])
})

it('opens no file for audio that comes once its capture was sealed or discarded', async () => {
  hear(TARGET, 'me')
  await vault.seal(TARGET)
  hear(TARGET, 'others')
  // Sealing waits for whatever was opened, so a file would be there by now.
  await vault.seal(TARGET)
  expect(files()).toHaveLength(1)

  await vault.discard(TARGET.meetingId)
  hear(TARGET, 'me')
  await vault.seal(TARGET)
  expect(files()).toEqual([])

  const unheard = { ...TARGET, capture: 2 }
  await vault.discard(unheard.meetingId, unheard.capture)
  hear(unheard)
  await vault.seal(unheard)
  expect(files()).toEqual([])

  const resumed = { ...TARGET, capture: 3 }
  hear(resumed)
  await vault.seal(resumed)
  expect(files()).toHaveLength(1)
})

it('places a later run of the encoder where the file had got to', async () => {
  hear(TARGET, 'me', 5_000)
  // The page was opened again after a long pause: its encoder counts from nothing.
  vault.span(TARGET, { track: 'me', segment: 'b', segmentMs: 0, meetingMs: 60_000 })
  vault.packet(TARGET, { track: 'me', segment: 'b', data: new Uint8Array(80), durationUs: 20_000 })
  await vault.seal(TARGET)
  expect(vault.sealed(TARGET, 'me')?.timeline).toEqual([
    { fileMs: 0, meetingMs: 5_000 },
    { fileMs: 194, meetingMs: 60_000 },
  ])
})

it('deletes a capture’s audio, and its key, when told to', async () => {
  hear(TARGET, 'me')
  const other = { meetingId: 'meeting-1', capture: 2 }
  hear(other, 'me')
  await vault.seal(TARGET)
  await vault.seal(other)
  await vault.discard('meeting-1', 1)
  expect(vault.tracksFor(TARGET)).toEqual([])
  expect(vault.tracksFor(other)).toHaveLength(1)
  expect(files()).toHaveLength(1)
  await vault.discardAll()
  expect(files()).toEqual([])
})
